"""Webserver und JSON-API."""
import json
import re
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from .engine import FLASH_KINDS, Engine
from .fixtures import CHANNEL_TYPES, DEVICE_TYPES, Library, to_int, validate_profile
from .importers import import_profile
from .output import Output
from .store import (GROUP_NAMES, Store, build_rig, clean_color, clean_colorfx, clean_device,
                    clean_group, clean_program, clean_schedule, clean_settings, clean_stage,
                    footprint, new_id, to_float)

ROOT = Path(__file__).resolve().parent.parent
MAX_BODY = 4 * 1024 * 1024
STATIC = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
          "/stage3d.js": ("stage3d.js", "text/javascript"), "/style.css": ("style.css", "text/css")}


def _ids(payload):
    ids = payload.get("devices")
    return [str(i) for i in ids] if isinstance(ids, list) else []


def _key(value):
    """Name einer Gruppe oder Auswahl, unter dem ihr Effekt läuft."""
    return re.sub(r"[^A-Za-z0-9_-]", "", str(value or ""))[:40] or "auswahl"


def _slot(program):
    kind = program["kind"]
    return "move" if kind == "move" else "chase" if kind == "chase" else "color"


def _hex(color):
    """Ungefähre Bildschirmfarbe einer Effektfarbe (mit Weiß, Amber und UV)."""
    get = lambda k: float(color.get(k) or 0)
    w, a, uv = get("w"), get("a"), get("uv")
    rgb = (get("r") + w + a + uv * .25, get("g") + w + a * .55, get("b") + w * .9 + uv)
    return "#" + "".join("%02x" % int(min(255, max(0, v))) for v in rgb)


class App:
    def __init__(self, data_dir, driver=None, path=None):
        self.library = Library(ROOT / "fixtures", Path(data_dir) / "fixtures")
        self.store = Store(data_dir, self.library)
        self.engine = Engine(self.store, self.library)
        settings = self.store.show["settings"]
        state = self.store.load_state() if settings["restore"] else None
        if state:
            try:
                self.engine.restore(state)
            except (AttributeError, TypeError, ValueError) as e:
                self.store.warning = "Letzter Zustand nicht lesbar: %s" % e
        self.rev = 1
        self.output = Output(lambda: self.engine.frame, driver or settings["driver"],
                             path if path is not None else settings["devicePath"])
        self._stop = threading.Event()
        self._threads = []

    # ------------------------------------------------------------ Hintergrund

    def start(self):
        self.output.start()
        self._threads = [threading.Thread(target=t, daemon=True)
                         for t in (self._tick_loop, self._save_loop)]
        for thread in self._threads:
            thread.start()

    def shutdown(self):
        # Hazer aus und noch einmal senden: manche Interfaces wiederholen den letzten Frame
        self.engine.hazer_stop()
        self.engine.tick()
        time.sleep(0.2)
        self._stop.set()
        self.output.stop()
        for thread in self._threads:
            thread.join(2)
        self.save_state()

    def _tick_loop(self):
        while not self._stop.is_set():
            start = time.monotonic()
            try:
                self.engine.tick()
            except Exception:  # die Ausgabe darf nie stehen bleiben
                traceback.print_exc()
                self._stop.wait(1)
            self._stop.wait(max(0.001, self.engine.TICK - (time.monotonic() - start)))

    def save_state(self):
        with self.engine.lock:
            self.engine.dirty = False
            state = self.engine.snapshot()
        try:
            self.store.save_state(state)
        except OSError:
            traceback.print_exc()

    def _save_loop(self):
        while not self._stop.wait(2):
            if self.engine.dirty:
                self.save_state()

    # ------------------------------------------------------------ Lesen

    def show(self):
        with self.engine.lock:
            show = self.store.show
            scenes = [{"id": s["id"], "name": s["name"], "fade": s.get("fade", 0),
                       "devices": list(s["values"]), "colors": self._scene_colors(s),
                       "fx": [{"slot": e["slot"], "effect": e["program"].get("effect"),
                               "shape": e["program"].get("shape"),
                               "angle": e["program"].get("angle", 0),
                               "label": e["program"].get("label"),
                               "colors": [_hex(c) for c in e["program"].get("colors") or []][:8]}
                              for e in s.get("fx") or []]}
                      for s in show["scenes"]]
            existing = {d["id"] for d in show["devices"]}
            groups = [dict(g, devices=[d for d in g["devices"] if d in existing])
                      for g in show["groups"]]
            devices = []
            for device in show["devices"]:
                model = self.engine.models.get(device["id"])
                profile = self.library.get(device["profile"])
                channels = [dict(c, key=k) for k, c in zip(model.keys, model.channels)] \
                    if model else []
                devices.append(dict(
                    device, channels=channels,
                    kind=profile["type"] if profile else "other",
                    panRange=model.pan_range if model else 540,
                    tiltRange=model.tilt_range if model else 270))
            return json.loads(json.dumps({
                "rev": self.rev, "profiles": self.library.list(), "devices": devices,
                "groups": groups, "scenes": scenes, "programs": show["programs"],
                "schedules": show["schedules"], "settings": show["settings"],
                "waypoints": show["waypoints"], "colorfx": show["colorfx"],
                "stage": clean_stage(show["stage"], existing),
                "warnings": [w for w in [self.store.warning] + self.library.errors if w],
                "channelTypes": CHANNEL_TYPES, "deviceTypes": DEVICE_TYPES}))

    def _scene_colors(self, scene):
        """Farben einer Stimmung für ihre Kachel."""
        colors = []
        for dev_id, saved in scene["values"].items():
            model = self.engine.models.get(dev_id)
            if not model or not model.heads:
                continue
            values = dict(model.defaults(), **saved)
            model.scale_zones(values)
            if not any(model.types[k] == "dimmer" for k in model.dimmers):
                for keys in model.heads.values():
                    for key in keys.values():
                        values[key] *= values["vdim"] / 255
            for color in Engine.preview_of(model, values)["colors"]:
                if color != "#000000" and color not in colors:
                    colors.append(color)
        return colors[:8]

    def live(self):
        with self.engine.lock:
            engine = self.engine
            now = engine.clock()
            values = {d: {k: int(round(v)) for k, v in vals.items()}
                      for d, vals in engine.values.items()}
            runs = []
            for run in engine.running:
                program = engine.program_of(run)
                if program:
                    runs.append({"id": run["id"], "slot": _slot(program),
                                 "devices": engine.active_devices(run),
                                 "program": run.get("program"), "owner": run.get("owner")})
            return {"rev": self.rev, "master": engine.master, "blackout": engine.blackout,
                    "running": [r["id"] for r in engine.running if "program" not in r],
                    "runs": runs, "scene": engine.scene,
                    "flash": sorted(k for k, t in engine.flash.items() if t > now),
                    "values": values, "preview": engine.preview, "hazer": engine.hazer_status(),
                    "output": self.output.status, "time": time.strftime("%H:%M")}

    # ------------------------------------------------------------ Aktionen

    def act(self, action, p):
        handler = getattr(self, "do_" + action.replace(".", "_"), None)
        if not handler:
            raise LookupError("Unbekannte Aktion")
        with self.engine.lock:
            return handler(p)

    def _changed(self):
        self.store.save()
        self.engine.refresh()
        self.engine.dirty = True
        self.rev += 1

    def do_color(self, p):
        head = p.get("head")
        self.engine.set_color(_ids(p), clean_color(p.get("color")),
                              None if head is None else to_int(head, 0, 255))

    def do_level(self, p):
        head = p.get("head")
        self.engine.set_level(_ids(p), p.get("level"),
                              head if isinstance(head, int) and not isinstance(head, bool) else None)

    def do_channel(self, p):
        self.engine.set_channel(_ids(p), str(p.get("key")), p.get("value"))

    def do_position(self, p):
        pan, tilt = p.get("pan"), p.get("tilt")
        self.engine.set_position(_ids(p),
                                 None if pan is None else to_float(pan, 0, 1, 0.5),
                                 None if tilt is None else to_float(tilt, 0, 1, 0.5))

    def do_positions(self, p):
        return {"positions": self.engine.positions(_ids(p))}

    def do_master(self, p):
        self.engine.set_master(p.get("value"))

    def do_blackout(self, p):
        self.engine.set_blackout(p.get("on"))

    def do_alloff(self, p):
        self.engine.all_off()

    def do_fx(self, p):
        slot = p.get("slot")
        if slot not in ("color", "move"):
            raise ValueError("Unbekannter Effektbereich")
        devices = _ids(p)
        settings = p.get("program")
        if not settings:
            self.engine.fx_off(devices, slot)
            return None
        if not isinstance(settings, dict):
            raise ValueError("Ungültige Effekteinstellungen")
        key = _key(p.get("key"))
        program = self.engine.set_fx(key, slot, dict(settings, devices=devices),
                                     inherit=str(p.get("inherit") or ""))
        if program and program["kind"] == "move" and program["shape"] == "points":
            self.store.show["waypoints"][key] = program["waypoints"]  # fürs nächste Mal
            self.store.save()
            self.rev += 1
        return None

    def do_flash(self, p):
        if p.get("kind") not in FLASH_KINDS:
            raise ValueError("Unbekannter Knopf")
        self.engine.set_flash(p["kind"], bool(p.get("on")))

    def do_identify(self, p):
        if not self.engine.identify(str(p.get("id"))):
            raise ValueError("Gerät nicht gefunden")

    def do_group_save(self, p):
        group = clean_group(p.get("group") or {}, [d["id"] for d in self.store.show["devices"]])
        self.store.put("groups", group)
        self._changed()
        return {"id": group["id"]}

    def do_stage_save(self, p):
        self.store.show["stage"] = clean_stage(p.get("stage"),
                                               [d["id"] for d in self.store.show["devices"]])
        self._changed()

    def do_group_delete(self, p):
        self.store.delete("groups", p.get("id"))
        self._changed()

    def do_hazer_level(self, p):
        self.engine.hazer_level(p.get("level"))

    def do_hazer_burst(self, p):
        self.engine.hazer_burst(p.get("seconds"), p.get("level"))

    def do_hazer_interval(self, p):
        self.engine.hazer_interval(p.get("on"), p.get("every"), p.get("duration"),
                                   p.get("level"))
        self._changed()

    def do_hazer_stop(self, p):
        self.engine.hazer_stop()

    def do_scene_save(self, p):
        old = self.store.find("scenes", p.get("id"))
        name = str(p.get("name") or (old or {}).get("name", "")).strip()[:60]
        if not name:
            raise ValueError("Bitte einen Namen angeben")
        captured = self.engine.capture(_ids(p))
        if captured["values"]:
            values, fx = captured["values"], captured["fx"]
        elif old:
            values, fx = old["values"], old.get("fx", [])
        else:
            raise ValueError("Bitte Lichtgeräte für die Stimmung auswählen")
        scene = {"id": old["id"] if old else new_id(), "name": name, "values": values, "fx": fx,
                 "fade": to_float(p.get("fade", (old or {}).get("fade")), 0, 600, 2)}
        self.store.put("scenes", scene)
        self._changed()
        return {"id": scene["id"]}

    def do_scene_recall(self, p):
        self.engine.recall_scene(p.get("id"))

    def do_scene_delete(self, p):
        self.store.delete("scenes", p.get("id"))
        self._changed()

    def do_rig_new(self, p):
        devices = build_rig(p.get("devices"), self.library, tidy=p.get("tidy", True) is not False)
        self.engine.all_off()
        backup = self.store.new_rig(devices)
        self._changed()
        return {"devices": len(devices), "backup": backup}

    def do_colorfx_save(self, p):
        entry = clean_colorfx(p.get("colorfx") or {})
        self.store.put("colorfx", entry)
        self._changed()
        return {"id": entry["id"]}

    def do_colorfx_delete(self, p):
        self.store.delete("colorfx", p.get("id"))
        self._changed()

    def do_program_save(self, p):
        show = self.store.show
        program = clean_program(p.get("program") or {}, [d["id"] for d in show["devices"]],
                                [s["id"] for s in show["scenes"]])
        self.store.put("programs", program)
        self._changed()
        return {"id": program["id"]}

    def do_program_delete(self, p):
        self.engine.stop(str(p.get("id")))
        self.store.delete("programs", p.get("id"))
        self._changed()

    def do_program_start(self, p):
        self.engine.start(p.get("id"))

    def do_program_stop(self, p):
        self.engine.stop(p.get("id"))

    def do_device_save(self, p):
        data = dict(p.get("device") or {})
        old = self.store.find("devices", data.get("id"))
        if not old:
            data.pop("id", None)
        count = 1 if old else to_int(p.get("count"), 1, 64, 1)
        first = clean_device(data, self.library)
        size = footprint(self.library.get(first["profile"]), first["mode"])
        devices = []
        for i in range(count):
            entry = dict(data, address=first["address"] + i * size)
            if count > 1:
                entry["name"] = "%s %d" % (first["name"], i + 1)
            devices.append(clean_device(entry, self.library))  # prüft alle vor dem Speichern
        if len(self.store.show["devices"]) + (0 if old else count) > 64:
            raise ValueError("Höchstens 64 Geräte")
        group = None
        if not old and p.get("group") == "new":
            kind = self.library.get(first["profile"])["type"]
            group = {"id": new_id(), "name": GROUP_NAMES.get(kind, "Neue Gruppe"), "devices": []}
            self.store.put("groups", group)
        elif not old and p.get("group"):
            group = self.store.find("groups", p.get("group"))
        for device in devices:
            self.store.put("devices", device)
            if group is not None:
                group["devices"].append(device["id"])
        self._changed()

    def do_device_delete(self, p):
        self.store.delete("devices", p.get("id"))
        self._changed()

    def do_profile_save(self, p):
        profile = validate_profile(p.get("profile"))
        replace = p.get("replaceId")
        if replace:
            for device in self.store.show["devices"]:
                if device["profile"] == replace \
                        and device["address"] + footprint(profile, device["mode"]) - 1 > 512:
                    raise ValueError("%s würde über Kanal 512 hinausragen" % device["name"])
        saved = self.library.save(profile, replace)
        self._changed()
        return {"id": saved["id"]}

    def do_profile_import(self, p):
        profile = import_profile(str(p.get("filename", "")), str(p.get("content", "")))
        saved = self.library.save(profile)
        self._changed()
        return {"id": saved["id"], "name": saved["name"], "modes": len(saved["modes"])}

    def do_profile_delete(self, p):
        if any(d["profile"] == p.get("id") for d in self.store.show["devices"]):
            raise ValueError("Das Profil wird noch von einem Gerät benutzt")
        self.library.delete(p.get("id"))
        self._changed()

    def do_schedule_save(self, p):
        show = self.store.show
        entry = clean_schedule(p.get("schedule") or {}, [s["id"] for s in show["scenes"]],
                               [s["id"] for s in show["programs"]])
        self.store.put("schedules", entry)
        self._changed()

    def do_schedule_delete(self, p):
        self.store.delete("schedules", p.get("id"))
        self._changed()

    def do_settings_save(self, p):
        settings = clean_settings(p.get("settings") or {}, self.store.show["settings"])
        self.store.show["settings"] = settings
        self.output.configure(settings["driver"], settings["devicePath"])
        self._changed()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30
    app = None  # wird in make_server gesetzt

    def log_message(self, *args):
        pass

    def _send(self, status, body, content_type="application/json", extra=None):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for name, value in (extra or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path in STATIC:
            name, content_type = STATIC[url.path]
            self._send(200, (ROOT / "web" / name).read_bytes(), content_type)
        elif url.path == "/api/show":
            self._send(200, self.app.show())
        elif url.path == "/api/live":
            self._send(200, self.app.live())
        elif url.path == "/api/profile":
            profile = self.app.library.get(parse_qs(url.query).get("id", [""])[0])
            if not profile:
                self._send(404, {"error": "Profil nicht gefunden"})
                return
            data = {k: v for k, v in profile.items() if k != "builtin"}
            self._send(200, json.dumps(data, ensure_ascii=False, indent=1).encode("utf-8"),
                       extra={"Content-Disposition":
                              'attachment; filename="%s.json"' % profile["id"]})
        else:
            self._send(404, {"error": "Nicht gefunden"})

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_BODY:
            self.close_connection = True
            self._send(413, {"error": "Anfrage zu groß oder ohne Länge"})
            return
        body = self.rfile.read(length)
        # Nur echtes JSON annehmen: fremde Webseiten können das nicht ohne Freigabe senden
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            self._send(415, {"error": "Content-Type muss application/json sein"})
            return
        path = urlparse(self.path).path
        try:
            payload = json.loads(body.decode("utf-8") or "{}")
            if not isinstance(payload, dict):
                raise ValueError("Objekt erwartet")
            if not path.startswith("/api/"):
                raise LookupError("Nicht gefunden")
            result = self.app.act(path[5:], payload)
        except LookupError as e:
            self._send(404, {"error": str(e)})
        except (ValueError, TypeError, AttributeError) as e:
            self._send(400, {"error": str(e)})
        except Exception as e:  # z. B. SD-Karte voll
            traceback.print_exc()
            self._send(500, {"error": str(e)})
        else:
            self._send(200, result or {"ok": True})


def make_server(app, host, port):
    handler = type("BoundHandler", (Handler,), {"app": app})
    server = ThreadingHTTPServer((host, port), handler)
    server.daemon_threads = True
    return server
