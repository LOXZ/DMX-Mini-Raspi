"""Gespeicherte Konfiguration: Geräte, Szenen, Programme, Zeitplan, Einstellungen."""
import json
import os
import secrets
import time
from pathlib import Path

from .fixtures import atomic_write, clamp, to_int
from .output import DRIVERS

EFFECTS = ("rainbow", "colorfade", "runner", "pulse")
SHAPES = ("circle", "eight", "line", "points")
MAX_ITEMS = 200
GROUP_NAMES = {"par": "PARs", "bar": "LED-Bars", "movinghead": "Moving Heads",
               "other": "Weitere Geräte"}


def to_float(value, low, high, default):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return default if number != number else float(clamp(number, low, high))


def new_id():
    return secrets.token_hex(4)


def _name(data):
    name = str(data.get("name", "")).strip()[:60]
    if not name:
        raise ValueError("Bitte einen Namen angeben")
    return name


def clean_color(color):
    if not isinstance(color, dict):
        raise ValueError("Ungültige Farbe")
    out = {k: to_int(color.get(k), 0, 255) for k in ("r", "g", "b", "w", "a", "uv")}
    rgb = color.get("rgb")
    if isinstance(rgb, (list, tuple)) and len(rgb) == 3:
        out["rgb"] = [to_int(x, 0, 255) for x in rgb]
    return out


def footprint(profile, mode_name):
    for mode in profile["modes"]:
        if mode["name"] == mode_name:
            return len(mode["channels"])
    return len(profile["modes"][0]["channels"])


def clean_device(data, library):
    profile = library.get(data.get("profile"))
    if not profile:
        raise ValueError("Unbekanntes Geräteprofil")
    mode = data.get("mode")
    if mode not in [m["name"] for m in profile["modes"]]:
        mode = profile["modes"][0]["name"]
    size = footprint(profile, mode)
    address = to_int(data.get("address"), 0, 9999)
    if not 1 <= address <= 513 - size:
        raise ValueError("Startadresse muss zwischen 1 und %d liegen" % (513 - size))
    return {"id": data.get("id") or new_id(), "name": _name(data), "profile": profile["id"],
            "mode": mode, "address": address,
            "invertPan": bool(data.get("invertPan")), "invertTilt": bool(data.get("invertTilt"))}


def clean_program(data, device_ids, scene_ids):
    kind = data.get("kind")
    out = {"id": data.get("id") or new_id(), "name": _name(data), "kind": kind}
    if kind == "chase":
        out["steps"] = [{"scene": s["scene"],
                         "hold": to_float(s.get("hold"), 0, 3600, 5),
                         "fade": to_float(s.get("fade"), 0, 600, 2)}
                        for s in data.get("steps", [])[:MAX_ITEMS] if s.get("scene") in scene_ids]
        if not out["steps"]:
            raise ValueError("Ein Ablauf braucht mindestens eine Stimmung")
        return out
    out["devices"] = [d for d in data.get("devices", []) if d in device_ids]
    if not out["devices"]:
        raise ValueError("Bitte mindestens ein Gerät auswählen")
    if kind == "effect":
        if data.get("effect") not in EFFECTS:
            raise ValueError("Unbekannter Effekt")
        out["effect"] = data["effect"]
        out["colors"] = [clean_color(c) for c in data.get("colors", [])[:16]] \
            or [clean_color({"r": 255}), clean_color({"b": 255})]
        out["period"] = to_float(data.get("period"), 0.5, 600, 10)
        out["brightness"] = to_int(data.get("brightness"), 0, 255, 255)
        out["spread"] = to_float(data.get("spread"), 0, 1, 1)
        out["segments"] = bool(data.get("segments"))
    elif kind == "move":
        if data.get("shape") not in SHAPES:
            raise ValueError("Unbekannte Bewegungsform")
        out["shape"] = data["shape"]
        out["period"] = to_float(data.get("period"), 1, 600, 10)
        out["panSize"] = to_float(data.get("panSize"), 0, 540, 90)
        out["tiltSize"] = to_float(data.get("tiltSize"), 0, 270, 45)
        out["angle"] = to_float(data.get("angle"), 0, 180, 0)
        out["phase"] = to_float(data.get("phase"), 0, 360, 0)
        out["mirror"] = bool(data.get("mirror"))
        waypoints = []
        for point in data.get("waypoints", [])[:MAX_ITEMS]:
            waypoints.append({d: {"pan": to_float(p.get("pan"), 0, 1, 0.5),
                                  "tilt": to_float(p.get("tilt"), 0, 1, 0.5)}
                              for d, p in point.items() if d in device_ids})
        out["waypoints"] = waypoints
        if out["shape"] == "points" and len(waypoints) < 2:
            raise ValueError("Bitte mindestens zwei Wegpunkte speichern")
    else:
        raise ValueError("Unbekannte Art von Ablauf")
    return out


def clean_group(data, device_ids):
    devices = list(dict.fromkeys(d for d in data.get("devices", []) if d in device_ids))
    if not devices:
        raise ValueError("Bitte mindestens ein Gerät auswählen")
    return {"id": data.get("id") or new_id(), "name": _name(data), "devices": devices}


ROOM = {"width": (2, 40, 10), "depth": (2, 40, 8), "height": (2, 15, 4)}


def default_stage():
    return {"room": {k: d for k, (_, _, d) in ROOM.items()}, "places": {}}


def clean_stage(data, device_ids):
    """Raumgröße und Platz jedes Geräts in der 3D-Ansicht (Meter und Grad)."""
    data = data if isinstance(data, dict) else {}
    room_in = data.get("room") if isinstance(data.get("room"), dict) else {}
    room = {k: round(to_float(room_in.get(k), low, high, d), 2) for k, (low, high, d) in ROOM.items()}
    places_in = data.get("places") if isinstance(data.get("places"), dict) else {}
    places = {}
    for dev_id, place in places_in.items():
        if dev_id not in device_ids or not isinstance(place, dict):
            continue
        number = lambda key, low, high, default: round(to_float(place.get(key), low, high, default), 3)
        places[dev_id] = {
            "x": number("x", -room["width"] / 2, room["width"] / 2, 0),
            "z": number("z", -room["depth"] / 2, room["depth"] / 2, 0),
            "y": number("y", 0, room["height"], 0),
            "yaw": number("yaw", -720, 720, 0) % 360,  # Richtung, 0 = zur Rückwand
            "tilt": number("tilt", 0, 180, 45),  # Neigung, 0 = nach unten, 180 = nach oben
            "hang": bool(place.get("hang")),  # Moving Head kopfüber
            "beam": number("beam", 2, 120, 25),  # Abstrahlwinkel
        }
    return {"room": room, "places": places}


def groups_by_kind(devices, library):
    """Startgruppen: je Geräteart eine (der Hazer bekommt keine)."""
    found = {}
    for device in devices:
        profile = library.get(device["profile"])
        kind = profile["type"] if profile else "other"
        if kind != "hazer":
            found.setdefault(kind, []).append(device["id"])
    return [{"id": kind, "name": GROUP_NAMES[kind], "devices": found[kind]}
            for kind in GROUP_NAMES if kind in found]


def clean_schedule(data, scene_ids, program_ids):
    text = str(data.get("time", ""))
    parts = text.split(":")
    if len(parts) != 2 or not all(p.isdigit() for p in parts) \
            or int(parts[0]) > 23 or int(parts[1]) > 59:
        raise ValueError("Uhrzeit im Format HH:MM angeben")
    days = sorted({to_int(d, 0, 6) for d in data.get("days", [])})
    if not days:
        raise ValueError("Mindestens einen Wochentag wählen")
    action = data.get("action")
    target = data.get("target", "")
    if action == "scene" and target not in scene_ids or \
            action == "program" and target not in program_ids:
        raise ValueError("Bitte eine Stimmung oder einen Ablauf auswählen")
    if action not in ("scene", "program", "off"):
        raise ValueError("Unbekannte Aktion")
    return {"id": data.get("id") or new_id(), "time": "%02d:%02d" % (int(parts[0]), int(parts[1])),
            "days": days, "action": action, "target": "" if action == "off" else target,
            "enabled": bool(data.get("enabled", True))}


def clean_settings(data, current):
    out = dict(current)
    if data.get("driver") in DRIVERS:
        out["driver"] = data["driver"]
    if "devicePath" in data:
        path = str(data["devicePath"]).strip()
        if path and not path.startswith("/dev/"):
            raise ValueError("Der Gerätepfad muss mit /dev/ beginnen")
        out["devicePath"] = path
    if "restore" in data:
        out["restore"] = bool(data["restore"])
    if "hazerAutoOff" in data:
        out["hazerAutoOff"] = to_int(data["hazerAutoOff"], 0, 1440, 180)
    return out


# ---------------------------------------------------------------- Startkonfiguration

def default_show():
    """8 PARs, 4 BARbaras, 2 Moving Heads, 1 Hazer mit ein paar Beispielen."""
    devices = []

    def add(prefix, count, profile, mode, start, step):
        for i in range(count):
            devices.append({"id": "%s%d" % (prefix, i + 1),
                            "name": "%s %d" % ({"par": "PAR", "bar": "Bar", "mh": "MH",
                                                "hz": "Hazer"}[prefix], i + 1),
                            "profile": profile, "mode": mode, "address": start + i * step,
                            "invertPan": False, "invertTilt": False})

    add("par", 8, "cameo-root-par-6", "9 Kanal", 1, 10)
    add("bar", 4, "fun-generation-led-barbara-16", "24 Kanal", 101, 30)
    add("mh", 2, "stairville-sonicpulse-mh-wash-1208", "19 Kanal", 251, 20)
    add("hz", 1, "stairville-afh-600-dmx-hazer", "1 Kanal", 301, 1)

    lights = [d["id"] for d in devices if d["id"].startswith(("par", "bar"))]

    warm = {"w": 180, "a": 255, "rgb": [255, 140, 45]}
    blue = {"b": 255}
    magenta = {"r": 255, "b": 180}
    amber = {"r": 120, "a": 255, "rgb": [255, 110, 0]}
    red = {"r": 255, "b": 40}

    def effect(name, **settings):
        return {"key": "all", "slot": "color", "program": dict(
            {"name": "Live", "kind": "effect", "effect": name, "devices": lights,
             "segments": True, "brightness": 255, "colors": []}, **settings)}

    scenes = [
        {"id": "warm", "name": "Warmweiß", "fade": 3, "colors": {"par": warm, "bar": warm}},
        {"id": "blue", "name": "Abendblau", "fade": 3, "colors": {"par": blue, "bar": magenta}},
        {"id": "sunset", "name": "Sunset", "fade": 3, "colors": {"par": amber, "bar": red}},
        {"id": "rainbow", "name": "Regenbogen", "fade": 3, "colors": {"par": warm, "bar": warm},
         "fx": [effect("rainbow", period=40, spread=1)]},
        {"id": "glow", "name": "Farbspiel warm", "fade": 3, "colors": {"par": amber, "bar": red},
         "fx": [effect("colorfade", period=30, spread=0.5, colors=[warm, amber, red, magenta])]},
    ]
    programs = [
        {"id": "ambient", "name": "Stimmungen im Wechsel", "kind": "chase",
         "steps": [{"scene": s["id"], "hold": 20, "fade": 8} for s in scenes[:3]]},
    ]
    return {"devices": devices, "groups": [], "scenes": scenes, "programs": programs,
            "schedules": [], "waypoints": {}, "stage": default_stage(),
            "settings": {"driver": "auto", "devicePath": "", "restore": True,
                         "hazerAutoOff": 180,
                         "hazer": {"every": 300, "duration": 10, "level": 128}}}


class Store:
    def __init__(self, data_dir, library):
        self.dir = Path(data_dir)
        self.library = library
        self.show_path = self.dir / "show.json"
        self.state_path = self.dir / "state.json"
        self.warning = ""
        self.show = None
        if self.show_path.exists():
            try:
                self.show = json.loads(self.show_path.read_text(encoding="utf-8"))
                defaults = default_show()["settings"]
                self.show["settings"] = dict(defaults, **self.show.get("settings", {}))
                for key in ("devices", "scenes", "programs", "schedules"):
                    if not isinstance(self.show.get(key), list):
                        raise ValueError("Abschnitt %s fehlt" % key)
                # Ältere Konfigurationen kannten noch keine Gruppen
                if not isinstance(self.show.get("groups"), list):
                    self.show["groups"] = groups_by_kind(self.show["devices"], library)
                if not isinstance(self.show.get("waypoints"), dict):
                    self.show["waypoints"] = {}
                self.show["stage"] = clean_stage(self.show.get("stage"),
                                                 [d["id"] for d in self.show["devices"]])
            except (ValueError, TypeError, AttributeError) as e:
                backup = self.dir / ("show.json.defekt-%d" % time.time())
                os.replace(self.show_path, backup)
                self.warning = "Konfiguration war defekt (%s), gesichert als %s" % (e, backup.name)
                self.show = None
        if self.show is None:
            self.show = self._initial()
            self.save()

    def _initial(self):
        show = default_show()
        # Beispielszenen erst hier in Kanalwerte umrechnen
        from .engine import scene_values
        device_ids = [d["id"] for d in show["devices"]]
        for scene in show["scenes"]:
            colors = scene.pop("colors")
            scene["values"] = scene_values(show["devices"], self.library, colors)
            scene["fx"] = [dict(e, program=clean_program(e["program"], device_ids, []))
                           for e in scene.get("fx", [])]
        show["programs"] = [clean_program(p, device_ids, [s["id"] for s in show["scenes"]])
                            for p in show["programs"]]
        show["groups"] = groups_by_kind(show["devices"], self.library)
        return show

    def save(self):
        atomic_write(self.show_path, self.show)

    def find(self, section, item_id):
        for item in self.show[section]:
            if item["id"] == item_id:
                return item
        return None

    def put(self, section, item):
        items = self.show[section]
        for i, old in enumerate(items):
            if old["id"] == item["id"]:
                items[i] = item
                return
        if len(items) >= MAX_ITEMS:
            raise ValueError("Maximale Anzahl erreicht")
        items.append(item)

    def delete(self, section, item_id):
        """Löscht einen Eintrag und alle Verweise darauf."""
        show = self.show
        show[section] = [x for x in show[section] if x["id"] != item_id]
        if section == "devices":
            programs = list(show["programs"])
            for scene in show["scenes"]:
                scene["values"].pop(item_id, None)
                programs += [e["program"] for e in scene.get("fx", [])]
            without = lambda points: [p for p in ({k: v for k, v in point.items() if k != item_id}
                                                  for point in points) if p]
            for program in programs:
                if "devices" in program:
                    program["devices"] = [d for d in program["devices"] if d != item_id]
                if "waypoints" in program:
                    program["waypoints"] = without(program["waypoints"])
            for scene in show["scenes"]:
                scene["fx"] = [e for e in scene.get("fx", []) if e["program"]["devices"]]
            for group in show["groups"]:
                group["devices"] = [d for d in group["devices"] if d != item_id]
            for key, points in show["waypoints"].items():
                show["waypoints"][key] = without(points)
            show["stage"]["places"].pop(item_id, None)
        elif section == "groups":
            show["waypoints"].pop(item_id, None)
        elif section == "scenes":
            for program in show["programs"]:
                if program["kind"] == "chase":
                    program["steps"] = [s for s in program["steps"] if s["scene"] != item_id]
        if section in ("scenes", "programs"):
            show["schedules"] = [s for s in show["schedules"] if s["target"] != item_id]

    def load_state(self):
        try:
            state = json.loads(self.state_path.read_text(encoding="utf-8"))
            return state if isinstance(state, dict) else None
        except (OSError, ValueError):
            return None

    def save_state(self, state):
        atomic_write(self.state_path, state)
