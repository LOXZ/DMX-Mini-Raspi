"""Berechnet den DMX-Frame: Grundwerte, Überblendungen, Programme, Master, Hazer."""
import colorsys
import copy
import math
import threading
import time

from .fixtures import COLOR_TYPES, channel_keys, clamp, mix, to_int
from .store import clean_program

FADE_TYPES = ("dimmer", "dimmer_fine", "haze") + COLOR_TYPES
LIGHT_KINDS = ("effect", "chase")
# Änderungen an diesen Kanälen lösen ein Gerät aus laufenden Lichtprogrammen
LIGHT_TYPES = ("color_macro", "effect") + COLOR_TYPES
DIMMER_TYPES = ("dimmer", "dimmer_fine")
FLASH_KINDS = ("white", "strobe", "black", "haze")
FLASH_HOLD = 15  # s: ohne Bestätigung vom Browser geht ein Flash von selbst aus
STROBE_HZ, STROBE_ON = 8, 0.4
WHITE = {"r": 255, "g": 255, "b": 255, "w": 255}


class Model:
    """Ein gepatchtes Gerät mit aufgelösten Kanalrollen."""

    def __init__(self, device, profile):
        mode = next((m for m in profile["modes"] if m["name"] == device.get("mode")),
                    profile["modes"][0])
        self.id = device["id"]
        self.address = device["address"]
        self.invert_pan = device.get("invertPan", False)
        self.invert_tilt = device.get("invertTilt", False)
        self.pan_range = profile.get("panRange") or 540
        self.tilt_range = profile.get("tiltRange") or 270
        self.channels = mode["channels"]
        self.keys = channel_keys(self.channels)
        self.types = {k: c["type"] for k, c in zip(self.keys, self.channels)}
        self.heads = {}
        self.pan = self.pan_fine = self.tilt = self.tilt_fine = None
        self.speed = []
        for key, ch in zip(self.keys, self.channels):
            type_ = ch["type"]
            if type_ in COLOR_TYPES:
                self.heads.setdefault(ch.get("head", 0), {}).setdefault(type_, key)
            elif type_ in ("pan", "pan_fine", "tilt", "tilt_fine") and not getattr(self, type_):
                setattr(self, type_, key)
            elif type_ == "pt_speed":
                self.speed.append((key, ch.get("fast", 0)))
        # Eigene Helligkeit je Farbbereich, wenn das Gerät mehrere hat (z. B. innen und außen)
        self.zone_levels = {h: "zl%d" % h for h in self.heads} if len(self.heads) > 1 else {}
        self.dimmers = self._of("dimmer", "dimmer_fine")
        self.macros = self._of("color_macro", "effect")
        self.haze = self._of("haze")

    def _of(self, *types):
        return [k for k in self.keys if self.types[k] in types]

    def defaults(self):
        values = {k: c.get("default", 0) for k, c in zip(self.keys, self.channels)}
        values["vdim"] = 255
        for key in self.zone_levels.values():
            values[key] = 255
        return values

    def scale_zones(self, values):
        """Farbkanäle jedes Bereichs mit seiner eigenen Helligkeit verrechnen."""
        for head, zkey in self.zone_levels.items():
            scale = values.get(zkey, 255) / 255
            if scale < 1:
                for key in self.heads[head].values():
                    values[key] *= scale

    def level(self, values):
        dim = [k for k in self.dimmers if self.types[k] == "dimmer"]
        return values[dim[0]] if dim else values["vdim"]

    def set_level(self, values, level):
        if self.dimmers:
            for key in self.dimmers:
                values[key] = level
        else:
            values["vdim"] = level

    def set_color(self, values, color, head=None):
        for h, keys in self.heads.items():
            if head is None or h == head:
                for type_, value in mix(color, keys).items():
                    values[keys[type_]] = value
        if self.heads:
            for key in self.macros:
                values[key] = 0


def step_colors(steps, phase):
    """Farbe eines eigenen Effekts an einer Stelle der Runde (0-1): von, nach, Anteil."""
    total = sum(st["hold"] + st["fade"] for st in steps)
    pos = (phase % 1) * total
    for i, st in enumerate(steps):
        if pos < st["hold"]:
            return st["color"], st["color"], 0.0
        pos -= st["hold"]
        if pos < st["fade"]:
            return st["color"], steps[(i + 1) % len(steps)]["color"], pos / st["fade"]
        pos -= st["fade"]
    return steps[0]["color"], steps[0]["color"], 0.0  # nur durch Rundung am Ende der Runde


def position(values, coarse, fine):
    if not coarse:
        return 0.5
    if fine:
        return (int(values[coarse]) * 256 + int(values[fine])) / 65535
    return values[coarse] / 255


def set_position(values, coarse, fine, pos):
    if not coarse:
        return
    pos = clamp(pos, 0.0, 1.0)
    if fine:
        values[coarse], values[fine] = divmod(int(round(pos * 65535)), 256)
    else:
        values[coarse] = int(round(pos * 255))


def scene_values(devices, library, colors_by_prefix):
    """Kanalwerte für die Beispielszenen der Startkonfiguration."""
    out = {}
    for device in devices:
        color = next((c for p, c in colors_by_prefix.items() if device["id"].startswith(p)), None)
        profile = library.get(device["profile"])
        if color is None or not profile:
            continue
        model = Model(device, profile)
        values = model.defaults()
        model.set_color(values, color)
        model.set_level(values, 255)
        out[device["id"]] = values
    return out


class Engine:
    TICK = 0.025

    def __init__(self, store, library, clock=time.monotonic):
        self.store, self.library, self.clock = store, library, clock
        self.lock = threading.RLock()
        self.models, self.values, self.fades = {}, {}, {}
        self.running = []
        self.master, self.blackout = 255, False
        self.hazer = {"level": 0, "burstUntil": 0.0, "burstLevel": 255, "intervalOn": False,
                      "intervalStart": 0.0, "since": None, "autoStopped": False}
        self.preview = {}
        self.flash, self.identifying = {}, {}
        self.scene = None  # zuletzt abgerufene Stimmung, bis man etwas ändert
        self.frame = bytes(512)
        self.dirty = False
        self._minute = None
        self.refresh()

    # ------------------------------------------------------------ Aufbau

    def refresh(self):
        """Nach Änderungen an Geräten, Profilen oder Programmen aufrufen."""
        with self.lock:
            models = {}
            for device in self.store.show["devices"]:
                profile = self.library.get(device["profile"])
                if profile:
                    models[device["id"]] = Model(device, profile)
            self.models = models
            values = {}
            for dev_id, model in models.items():
                fresh = model.defaults()
                old = self.values.get(dev_id, {})
                values[dev_id] = {k: old.get(k, v) for k, v in fresh.items()}
            self.values = values
            self.fades = {d: {k: f for k, f in fades.items() if k[0] == "@" or k in values[d]}
                          for d, fades in self.fades.items() if d in values}
            self.running = [r for r in self.running
                            if self.program_of(r) and self.active_devices(r)]
            self._render(self.clock())

    def _program_devices(self, program):
        if program["kind"] != "chase":
            return [d for d in program["devices"] if d in self.models]
        devices = []
        for step in program["steps"]:
            scene = self.store.find("scenes", step["scene"])
            for dev_id in (scene or {}).get("values", {}):
                if dev_id in self.models and dev_id not in devices:
                    devices.append(dev_id)
        return devices

    def program_of(self, run):
        """Gespeichertes Programm oder die eigenen Einstellungen eines Gruppeneffekts."""
        return run.get("program") or self.store.find("programs", run["id"])

    def active_devices(self, run):
        program = self.program_of(run)
        if not program:
            return []
        return [d for d in self._program_devices(program) if d not in run["released"]]

    # ------------------------------------------------------------ Bedienung

    def _lights(self, ids):
        return [self.models[i] for i in ids if i in self.models and not self.models[i].haze]

    def _release(self, dev_ids, kinds=LIGHT_KINDS, keep=()):
        targets = set(dev_ids)
        remaining = []
        for run in self.running:
            program = self.program_of(run)
            if program and program["kind"] in kinds and not any(run is k for k in keep):
                run["released"].update(targets & set(self._program_devices(program)))
                if not self.active_devices(run):
                    continue
            remaining.append(run)
        # Effekte einer Szenenfolge enden mit ihr
        alive = {r["id"] for r in remaining}
        self.running = [r for r in remaining if r.get("owner", r["id"]) in alive]

    def _claim(self, run, keep=(), lift=True):
        """Ein neu gestartetes Programm übernimmt seine Geräte: das Neueste gewinnt."""
        program = self.program_of(run)
        active = self.active_devices(run)
        kinds = ("move",) if program["kind"] == "move" else LIGHT_KINDS
        self._release(active, kinds, keep=(run,) + tuple(keep))
        if program["kind"] != "effect" or not lift:
            return
        # Effekte folgen der Helligkeit des Geräts, ein dunkles Gerät geht dafür an
        for dev_id in active:
            model, values = self.models[dev_id], self.values[dev_id]
            fading = self.fades.get(dev_id, {})
            if model.level(values) == 0 and not any(k in fading for k in model.dimmers + ["vdim"]):
                model.set_level(values, 255)

    def _cancel_fades(self, model, values_keys):
        fades = self.fades.get(model.id, {})
        for key in values_keys:
            fades.pop(key, None)

    def set_color(self, ids, color, head=None):
        with self.lock:
            models = self._lights(ids)
            self._release([m.id for m in models])
            for m in models:
                values = self.values[m.id]
                self._cancel_fades(m, [k for h, keys in m.heads.items() if head is None or h == head
                                       for k in keys.values()])
                m.set_color(values, color, head)
                lit = any(color.get(k) for k in ("r", "g", "b", "w", "a", "uv"))
                if lit and m.heads and m.level(values) == 0:
                    self._cancel_fades(m, m.dimmers + ["vdim"])
                    m.set_level(values, 255)
            self.scene = None
            self.dirty = True

    def set_level(self, ids, level, head=None):
        with self.lock:
            models = self._lights(ids)
            if head is not None:
                # nur die Helligkeit eines Farbbereichs (z. B. innen), der Dimmer bleibt
                for m in models:
                    key = m.zone_levels.get(head)
                    if key:
                        self._cancel_fades(m, [key])
                        self.values[m.id][key] = to_int(level, 0, 255)
                self.scene = None
                self.dirty = True
                return
            # Effekte laufen mit der neuen Helligkeit weiter, Szenenfolgen geben das Gerät frei
            self._release([m.id for m in models], ("chase",))
            for m in models:
                self._cancel_fades(m, m.dimmers + ["vdim"])
                m.set_level(self.values[m.id], to_int(level, 0, 255))
            self.scene = None
            self.dirty = True

    def set_channel(self, ids, key, value):
        with self.lock:
            models = [m for m in self._lights(ids) if key in m.types]
            if models and models[0].types[key] in LIGHT_TYPES:
                self._release([m.id for m in models])
            elif models and models[0].types[key] in DIMMER_TYPES:
                self._release([m.id for m in models], ("chase",))
            if models:
                self.scene = None
            for m in models:
                axis = {"pan": "@pan", "pan_fine": "@pan",
                        "tilt": "@tilt", "tilt_fine": "@tilt"}.get(m.types[key], key)
                self._cancel_fades(m, [axis])
                self.values[m.id][key] = to_int(value, 0, 255)
            self.dirty = True

    def set_position(self, ids, pan=None, tilt=None):
        with self.lock:
            models = [m for m in self._lights(ids) if m.pan or m.tilt]
            # Wegpunkt-Bewegungen ignorieren die Grundposition, also dort freigeben
            for run in list(self.running):
                program = self.program_of(run)
                if program and program["kind"] == "move" and program["shape"] == "points":
                    run["released"].update(m.id for m in models)
                    if not self.active_devices(run):
                        self.running.remove(run)
            for m in models:
                values = self.values[m.id]
                if pan is not None:
                    self._cancel_fades(m, ["@pan"])
                    set_position(values, m.pan, m.pan_fine, float(pan))
                if tilt is not None:
                    self._cancel_fades(m, ["@tilt"])
                    set_position(values, m.tilt, m.tilt_fine, float(tilt))
            self.dirty = True

    def positions(self, ids):
        with self.lock:
            out = {}
            for m in self._lights(ids):
                if m.pan or m.tilt:
                    values = self.values[m.id]
                    out[m.id] = {"pan": position(values, m.pan, m.pan_fine),
                                 "tilt": position(values, m.tilt, m.tilt_fine)}
            return out

    def set_master(self, value):
        with self.lock:
            self.master = to_int(value, 0, 255, 255)
            self.dirty = True

    def set_blackout(self, on):
        with self.lock:
            self.blackout = bool(on)
            self.dirty = True

    def all_off(self):
        with self.lock:
            self.running = []
            self.fades = {}
            self.flash = {}
            for m in self._lights(list(self.models)):
                m.set_level(self.values[m.id], 0)
            self.hazer_stop()
            self.scene = None
            self.dirty = True

    def set_flash(self, kind, on):
        """Wirkt, solange der Knopf gehalten wird; der Browser bestätigt alle paar Sekunden."""
        with self.lock:
            if on:
                self.flash[kind] = self.clock() + FLASH_HOLD
            else:
                self.flash.pop(kind, None)

    def identify(self, dev_id, seconds=5):
        """Lässt ein Gerät weiß blinken, damit man es im Raum findet."""
        with self.lock:
            if dev_id not in self.models:
                return False
            self.identifying[dev_id] = self.clock() + seconds
            return True

    # ------------------------------------------------------------ Gruppeneffekte

    def set_fx(self, key, slot, program, inherit=None):
        """Startet oder ändert den Farbeffekt (slot color) oder die Bewegung (slot move)."""
        with self.lock:
            cleaned = self._add_fx(key, slot, program, inherit=inherit)
            self.scene = None
            return cleaned

    def fx_off(self, ids, slot):
        """Beendet Effekte auf diesen Geräten; die Farben bleiben so, wie sie gerade sind."""
        with self.lock:
            kind = "move" if slot == "move" else "effect"
            models = self._lights(ids)
            if kind == "effect":
                work = {d: dict(v) for d, v in self.values.items()}
                now, covered = self.clock(), set()
                for run in self.running:
                    program = self.program_of(run)
                    if program and program["kind"] == "effect":
                        self._effect(program, run, now, work)
                        covered.update(self.active_devices(run))
                for m in models:
                    if m.id in covered:
                        self._cancel_fades(m, list(self.values[m.id]))
                        self.values[m.id] = work[m.id]
                self.scene = None
            self._release([m.id for m in models], (kind,))
            self.dirty = True

    def _add_fx(self, key, slot, program, owner=None, released=(), inherit=None, lift=True):
        if slot not in ("color", "move"):
            raise ValueError("Unbekannter Effektbereich")
        kind = "move" if slot == "move" else "effect"
        program = clean_program(dict(program, kind=kind, name=program.get("name") or "Live"),
                                list(self.models), [])
        run_id = "chase:%s:%s:%s" % (owner["id"], key, slot) if owner else "fx:%s:%s" % (key, slot)
        now = self.clock()
        run = {"id": run_id, "key": key, "slot": slot, "program": program, "start": now,
               "released": set(released), "step": None, "next": 0.0}
        if owner:
            run["owner"] = owner["id"]
        old = next((r for r in self.running if r["id"] == run_id), None)
        source = old or next((r for r in self.running if r["id"] == inherit), None)
        before = source and self.program_of(source)
        if before and before["kind"] == kind:
            # Gleiche Stelle im Ablauf behalten, damit Tempoänderungen nicht springen
            run["start"] = now - (now - source["start"]) / before["period"] * program["period"]
        if old:
            self.running[self.running.index(old)] = run
        else:
            self.running.append(run)
        if not self.active_devices(run):
            self.running.remove(run)
            return None
        # Nur ein neuer Effekt schaltet dunkle Geräte an, Änderungen am laufenden nicht
        self._claim(run, keep=(owner,) if owner else (), lift=lift and old is None)
        self.dirty = True
        return program

    def _start_scene_fx(self, scene, owner=None):
        started = set()
        for entry in scene.get("fx") or []:
            try:
                program = entry["program"]
                if owner:
                    program = dict(program, devices=[d for d in program["devices"]
                                                     if d not in owner["released"]])
                key, slot = str(entry["key"]), entry["slot"]
                if self._add_fx(key, slot, program, owner=owner):
                    started.add("chase:%s:%s:%s" % (owner["id"], key, slot) if owner
                                else "fx:%s:%s" % (key, slot))
            except (KeyError, TypeError, ValueError, AttributeError):
                pass  # Gerät gelöscht oder Eintrag unbrauchbar
        return started

    # ------------------------------------------------------------ Szenen

    def capture(self, ids):
        """Grundwerte und laufende Effekte und Bewegungen der Geräte (Szenenfolgen nicht)."""
        with self.lock:
            models = self._lights(ids)
            wanted = {m.id for m in models}
            fx = []
            for run in self.running:
                program = self.program_of(run)
                if not program or program["kind"] == "chase":
                    continue
                devices = [d for d in self.active_devices(run) if d in wanted]
                if devices:
                    fx.append({"key": run.get("key") or run["id"],
                               "slot": "move" if program["kind"] == "move" else "color",
                               "program": dict(copy.deepcopy(program), devices=devices)})
            values = {m.id: {k: int(round(v)) for k, v in self.values[m.id].items()}
                      for m in models}
            return {"values": values, "fx": fx}

    def _apply(self, model, target, fade, now):
        values = self.values[model.id]
        fades = self.fades.setdefault(model.id, {})
        handled = set()
        for axis, coarse, fine in (("@pan", model.pan, model.pan_fine),
                                   ("@tilt", model.tilt, model.tilt_fine)):
            if coarse and coarse in target:
                goal = (target[coarse] * 256 + target.get(fine, 0)) / 65535 if fine \
                    else target[coarse] / 255
                if fade > 0:
                    fades[axis] = (position(values, coarse, fine), goal, now, fade)
                else:
                    fades.pop(axis, None)
                    set_position(values, coarse, fine, goal)
                handled.update((coarse, fine))
        for key, goal in target.items():
            if key in handled or key not in values:
                continue
            if fade > 0 and (key == "vdim" or key in model.zone_levels.values()
                             or model.types.get(key) in FADE_TYPES):
                fades[key] = (values[key], goal, now, fade)
            else:
                fades.pop(key, None)
                values[key] = goal

    def recall_scene(self, scene_id, fade=None):
        with self.lock:
            scene = self.store.find("scenes", scene_id)
            if not scene:
                raise ValueError("Stimmung nicht gefunden")
            now = self.clock()
            models = self._lights(list(scene["values"]))
            self._release([m.id for m in models])
            # Eine Stimmung bringt ihre eigene Bewegung mit (oder keine)
            self._release([m.id for m in models if m.pan or m.tilt], ("move",))
            for m in models:
                # ältere Stimmungen kennen keine Bereichshelligkeit: dann volle Helligkeit
                target = dict({k: 255 for k in m.zone_levels.values()}, **scene["values"][m.id])
                self._apply(m, target,
                            scene.get("fade", 0) if fade is None else fade, now)
            self._start_scene_fx(scene)
            self.scene = scene_id
            self.dirty = True

    # ------------------------------------------------------------ Programme

    def start(self, program_id, released=()):
        with self.lock:
            program = self.store.find("programs", program_id)
            if not program:
                raise ValueError("Ablauf nicht gefunden")
            self.stop(program_id)
            run = {"id": program_id, "start": self.clock(), "released": set(released),
                   "step": None, "next": 0.0}
            self.running.append(run)
            if not self.active_devices(run):
                self.running.remove(run)
                return
            self._claim(run)
            self.scene = None  # ab jetzt zeigt der Ablauf, was zu sehen ist
            self.dirty = True

    def stop(self, program_id=None):
        with self.lock:
            self.running = [r for r in self.running if program_id is not None
                            and program_id not in (r["id"], r.get("owner"))]
            self.dirty = True

    def _step_chases(self, now):
        for run in list(self.running):
            program = self.program_of(run)
            if not program or program["kind"] != "chase" or now < run["next"] \
                    or not any(r is run for r in self.running):
                continue
            steps = [s for s in program["steps"] if self.store.find("scenes", s["scene"])]
            if not steps:
                continue
            run["step"] = 0 if run["step"] is None else (run["step"] + 1) % len(steps)
            step = steps[run["step"] % len(steps)]
            scene = self.store.find("scenes", step["scene"])
            values = scene["values"]
            for m in self._lights(list(values)):
                if m.id not in run["released"]:
                    self._apply(m, values[m.id], step["fade"], now)
            # Effekte der Stimmung laufen mit, bis der nächste Schritt kommt
            started = self._start_scene_fx(scene, owner=run)
            self.running = [r for r in self.running
                            if r.get("owner") != run["id"] or r["id"] in started]
            duration = max(0.1, step["fade"] + step["hold"])
            base = run["next"] if 0 < now - run["next"] < 1 else now
            run["next"] = base + duration

    def _advance_fades(self, now):
        for dev_id, fades in self.fades.items():
            model, values = self.models[dev_id], self.values[dev_id]
            for key, (start_value, goal, start, duration) in list(fades.items()):
                p = clamp((now - start) / duration, 0.0, 1.0)
                value = goal if p >= 1 else start_value + (goal - start_value) * p
                if key == "@pan":
                    set_position(values, model.pan, model.pan_fine, value)
                elif key == "@tilt":
                    set_position(values, model.tilt, model.tilt_fine, value)
                else:
                    values[key] = value
                if p >= 1:
                    del fades[key]

    def _effect(self, program, run, now, work):
        t = (now - run["start"]) / program["period"]
        segments = []
        for dev_id in program["devices"]:
            model = self.models.get(dev_id)
            if not model or model.haze or dev_id in run["released"]:
                continue
            values = work[dev_id]
            base = model.level(self.values[dev_id]) / 255
            model.set_level(values, program["brightness"] * base)
            if model.heads:  # ohne Farbkanäle ist das Farbmakro die einzige Farbe
                for key in model.macros:
                    values[key] = 0
            if program["segments"]:
                segments += [(model, h) for h in sorted(model.heads)]
            elif model.heads:
                segments.append((model, None))
        count = len(segments)
        colors, kind = program["colors"], program["effect"]
        direction = program.get("direction", "forward")
        # Rückwärts zählt von hinten, hin und her wechselt nach jeder Runde die Richtung
        mirrored = direction == "backward" or direction == "bounce" and math.floor(t) % 2 == 1
        for n, (model, head) in enumerate(segments):
            i = count - 1 - n if mirrored else n
            phase = t - program["spread"] * i / count
            level = 1.0
            if kind == "rainbow":
                r, g, b = colorsys.hsv_to_rgb(phase % 1, 1, 1)
                color = {"r": r * 255, "g": g * 255, "b": b * 255}
            elif kind in ("colorfade", "steps"):
                if kind == "steps":
                    first, second, f = step_colors(program["steps"], phase)
                else:
                    pos = (phase % 1) * len(colors)
                    first = colors[int(pos) % len(colors)]
                    second = colors[(int(pos) + 1) % len(colors)]
                    f = pos - int(pos)
                heads = model.heads.values() if head is None else [model.heads[head]]
                # Erst je Gerät mischen, dann überblenden, damit Ersatzfarben stimmen
                for keys in heads:
                    a, b = mix(first, keys), mix(second, keys)
                    for type_, key in keys.items():
                        work[model.id][key] = a[type_] + (b[type_] - a[type_]) * f
                continue
            elif kind == "pulse":
                level = 0.5 - 0.5 * math.cos(2 * math.pi * phase)
                color = colors[math.floor(phase) % len(colors)]
            else:  # runner: ein Lichtfleck wandert über alle Segmente
                head_pos = (t % 1) * count
                distance = abs(i - head_pos)
                distance = min(distance, count - distance)
                level = max(0.0, 1 - distance / max(1.5, count / 8))
                color = colors[math.floor(t) % len(colors)]
            values = work[model.id]
            model.set_color(values, color, head)
            if level < 1:
                for h, keys in model.heads.items():
                    if head is None or h == head:
                        for key in keys.values():
                            values[key] *= level

    def _move(self, program, run, now, work):
        t = (now - run["start"]) / program["period"]
        index = -1
        for dev_id in program["devices"]:
            model = self.models.get(dev_id)
            if not model or not (model.pan or model.tilt):
                continue
            index += 1  # Versatz bleibt gleich, auch wenn ein Kopf freigegeben ist
            if dev_id in run["released"]:
                continue
            values = work[dev_id]
            shift = program["phase"] * index / 360
            if program["shape"] == "points":
                points = [p[dev_id] for p in program["waypoints"] if dev_id in p]
                if not points:
                    continue
                pos = ((t + shift) % 1) * len(points)
                a, b = points[int(pos) % len(points)], points[(int(pos) + 1) % len(points)]
                f = pos - int(pos)
                f = f * f * (3 - 2 * f)  # sanft anfahren und bremsen
                pan = a["pan"] + (b["pan"] - a["pan"]) * f
                tilt = a["tilt"] + (b["tilt"] - a["tilt"]) * f
            else:
                angle = 2 * math.pi * (t + shift)
                if program["shape"] == "circle":
                    dx, dy = math.cos(angle), math.sin(angle)
                elif program["shape"] == "eight":
                    dx, dy = math.sin(angle), math.sin(2 * angle)
                else:
                    direction = math.radians(program["angle"])
                    dx = math.sin(angle) * math.cos(direction)
                    dy = math.sin(angle) * math.sin(direction)
                if program["mirror"] and index % 2:
                    dx = -dx
                base = self.values[dev_id]
                pan = position(base, model.pan, model.pan_fine) \
                    + dx * program["panSize"] / 2 / model.pan_range
                tilt = position(base, model.tilt, model.tilt_fine) \
                    + dy * program["tiltSize"] / 2 / model.tilt_range
            set_position(values, model.pan, model.pan_fine, pan)
            set_position(values, model.tilt, model.tilt_fine, tilt)
            for key, fast in model.speed:
                values[key] = fast

    # ------------------------------------------------------------ Hazer

    def _hazer_active(self, now):
        h = self.hazer
        return bool(h["level"] or h["intervalOn"] or now < h["burstUntil"])

    def _hazer_touch(self):
        now = self.clock()
        if not self._hazer_active(now):
            self.hazer["since"] = None
        elif self.hazer["since"] is None:
            self.hazer["since"] = now
            self.hazer["autoStopped"] = False

    def hazer_level(self, level):
        with self.lock:
            self.hazer["level"] = to_int(level, 0, 255)
            self._hazer_touch()

    def hazer_burst(self, seconds, level):
        with self.lock:
            self.hazer["burstUntil"] = self.clock() + to_int(seconds, 1, 60, 5)
            self.hazer["burstLevel"] = to_int(level, 0, 255, 255)
            self._hazer_touch()

    def hazer_interval(self, on, every=None, duration=None, level=None):
        with self.lock:
            config = self.store.show["settings"]["hazer"]
            if every is not None:
                config["every"] = to_int(every, 10, 3600, 300)
            if duration is not None:
                config["duration"] = to_int(duration, 1, 600, 10)
            if level is not None:
                config["level"] = to_int(level, 0, 255, 128)
            config["duration"] = min(config["duration"], config["every"])
            if on and not self.hazer["intervalOn"]:
                self.hazer["intervalStart"] = self.clock()
            self.hazer["intervalOn"] = bool(on)
            self._hazer_touch()

    def hazer_stop(self):
        with self.lock:
            self.hazer.update(level=0, burstUntil=0.0, intervalOn=False, since=None)

    def _hazer_value(self, now):
        h, config = self.hazer, self.store.show["settings"]["hazer"]
        value = h["level"]
        if now < h["burstUntil"]:
            value = max(value, h["burstLevel"])
        if h["intervalOn"] and (now - h["intervalStart"]) % config["every"] < config["duration"]:
            value = max(value, config["level"])
        if self.flash.get("haze", 0) > now:
            value = 255
        return value

    def _hazer_timeout(self, now):
        limit = self.store.show["settings"]["hazerAutoOff"] * 60
        if not self._hazer_active(now):
            self.hazer["since"] = None
        elif limit and self.hazer["since"] is not None and now - self.hazer["since"] >= limit:
            self.hazer_stop()
            self.hazer["autoStopped"] = True

    def hazer_status(self):
        now = self.clock()
        return {"level": self.hazer["level"], "intervalOn": self.hazer["intervalOn"],
                "output": self._hazer_value(now), "autoStopped": self.hazer["autoStopped"]}

    # ------------------------------------------------------------ Zeitplan und Takt

    def _schedule(self, wall):
        minute = (wall.tm_year, wall.tm_yday, wall.tm_hour, wall.tm_min)
        if minute == self._minute:
            return
        self._minute = minute
        clock_text = "%02d:%02d" % (wall.tm_hour, wall.tm_min)
        for entry in self.store.show["schedules"]:
            if not entry["enabled"] or entry["time"] != clock_text \
                    or wall.tm_wday not in entry["days"]:
                continue
            if entry["action"] == "off":
                self.all_off()
                continue
            self.blackout = False
            try:
                if entry["action"] == "scene":
                    self.recall_scene(entry["target"])
                else:
                    self.start(entry["target"])
            except ValueError:
                pass  # Ziel wurde inzwischen gelöscht

    def tick(self, wall=None):
        with self.lock:
            now = self.clock()
            self.flash = {k: t for k, t in self.flash.items() if t > now}
            self.identifying = {k: t for k, t in self.identifying.items() if t > now}
            self._schedule(wall or time.localtime())
            self._hazer_timeout(now)
            self._step_chases(now)
            self._advance_fades(now)
            self._render(now)

    def _render(self, now):
        work = {d: dict(v) for d, v in self.values.items()}
        for run in self.running:
            program = self.program_of(run)
            if program and program["kind"] == "effect":
                self._effect(program, run, now, work)
            elif program and program["kind"] == "move":
                self._move(program, run, now, work)
        flash = {k for k, t in self.flash.items() if t > now}
        master = 0.0 if self.blackout or "black" in flash else self.master / 255
        if "white" in flash:
            master = 1.0
        if "strobe" in flash and (now * STROBE_HZ) % 1 >= STROBE_ON:
            master = 0.0
        blink = (now * 2) % 1 < 0.5
        haze = self._hazer_value(now)
        frame, preview = bytearray(512), {}
        for dev_id, model in self.models.items():
            values = work[dev_id]
            if model.haze:
                for key in model.haze:
                    values[key] = haze
            else:
                model.scale_zones(values)
                factor = master
                if "white" in flash or self.identifying.get(dev_id, 0) > now:
                    model.set_color(values, WHITE)
                    model.set_level(values, 255)
                    if self.identifying.get(dev_id, 0) > now:
                        factor = 1.0 if blink else 0.0
                if model.dimmers:
                    for key in model.dimmers:
                        values[key] *= factor
                else:
                    scale = values["vdim"] / 255 * factor
                    for keys in model.heads.values():
                        for key in keys.values():
                            values[key] *= scale
                    if not model.heads and factor == 0:
                        for key in model.macros:
                            values[key] = 0
                preview[dev_id] = self.preview_of(model, values)
            for invert, coarse, fine in ((model.invert_pan, model.pan, model.pan_fine),
                                         (model.invert_tilt, model.tilt, model.tilt_fine)):
                if invert and coarse:
                    set_position(values, coarse, fine, 1 - position(values, coarse, fine))
            for offset, key in enumerate(model.keys):
                channel = model.address - 1 + offset
                if channel < 512:
                    frame[channel] = int(clamp(values[key] + 0.5, 0, 255))
        self.frame, self.preview = bytes(frame), preview

    @staticmethod
    def preview_of(model, values):
        """Näherungsfarbe für die Anzeige im Browser."""
        dimmer = [k for k in model.dimmers if model.types[k] == "dimmer"]
        level = values[dimmer[0]] / 255 if dimmer else 1.0
        colors = []
        for head in sorted(model.heads):
            c = {t: values[k] for t, k in model.heads[head].items()}
            w, a, uv = c.get("white", 0), c.get("amber", 0), c.get("uv", 0)
            rgb = (c.get("red", 0) + w + a + 0.3 * uv,
                   c.get("green", 0) + w + 0.6 * a,
                   c.get("blue", 0) + w + 0.8 * uv)
            colors.append("#%02x%02x%02x" % tuple(int(min(255, x) * level) for x in rgb))
        if not colors:
            gray = int(level * 160) if dimmer else 0
            colors = ["#%02x%02x%02x" % (gray, gray, gray)]
        out = {"colors": colors}
        if model.pan or model.tilt:
            out["pan"] = position(values, model.pan, model.pan_fine)
            out["tilt"] = position(values, model.tilt, model.tilt_fine)
        return out

    # ------------------------------------------------------------ Zustand merken

    def snapshot(self):
        with self.lock:
            values = {d: dict(v) for d, v in self.values.items()}
            # Laufende Überblendungen mit ihrem Ziel speichern
            for dev_id, fades in self.fades.items():
                model = self.models[dev_id]
                for key, fade in fades.items():
                    if key == "@pan":
                        set_position(values[dev_id], model.pan, model.pan_fine, fade[1])
                    elif key == "@tilt":
                        set_position(values[dev_id], model.tilt, model.tilt_fine, fade[1])
                    else:
                        values[dev_id][key] = fade[1]
            running = []
            for r in self.running:
                if r.get("owner"):
                    continue  # kommt mit seiner Szenenfolge wieder
                entry = {"id": r["id"], "released": sorted(r["released"])}
                if "program" in r:
                    entry.update(program=r["program"], key=r["key"], slot=r["slot"])
                running.append(entry)
            return {"values": values, "master": self.master, "blackout": self.blackout,
                    "running": running}

    def restore(self, state):
        """Der Hazer wird bewusst nicht wiederhergestellt."""
        with self.lock:
            for dev_id, saved in (state.get("values") or {}).items():
                values, model = self.values.get(dev_id), self.models.get(dev_id)
                if values is None or model.haze:
                    continue
                for key, value in saved.items():
                    if key in values:
                        values[key] = to_int(value, 0, 255)
            self.master = to_int(state.get("master"), 0, 255, 255)
            self.blackout = bool(state.get("blackout"))
            for entry in state.get("running") or []:
                try:
                    if entry.get("program"):
                        self._add_fx(str(entry["key"]), entry["slot"], entry["program"],
                                     released=entry.get("released", []), lift=False)
                    else:
                        self.start(entry["id"], entry.get("released", []))
                except (ValueError, KeyError, TypeError, AttributeError):
                    pass
            self.dirty = False
