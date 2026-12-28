"""Geräteprofile: Laden, Prüfen, Speichern."""
import json
import os
import re
from pathlib import Path

COLOR_TYPES = ("red", "green", "blue", "white", "amber", "uv")
CHANNEL_TYPES = (
    "dimmer", "dimmer_fine") + COLOR_TYPES + (
    "pan", "pan_fine", "tilt", "tilt_fine", "pt_speed", "strobe",
    "color_macro", "effect", "haze", "fan", "other")
DEVICE_TYPES = ("par", "bar", "movinghead", "hazer", "other")
# Kanalarten, deren Name Teil des Schlüssels ist (es kann mehrere verschiedene geben)
NAMED_TYPES = ("other", "effect", "color_macro", "fan")


def clamp(value, low, high):
    return low if value < low else high if value > high else value


def to_int(value, low, high, default=0):
    try:
        return int(clamp(round(float(value)), low, high))
    except (TypeError, ValueError, OverflowError):
        return default


def slug(text):
    text = text.lower()
    for a, b in (("ä", "ae"), ("ö", "oe"), ("ü", "ue"), ("ß", "ss")):
        text = text.replace(a, b)
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")[:80] or "geraet"


def atomic_write(path, data):
    """Schreibt JSON so, dass bei Stromausfall nie eine halbe Datei zurückbleibt."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def channel_keys(channels):
    """Stabile Schlüssel je Kanal, damit Szenen einen Moduswechsel überstehen."""
    seen, keys = {}, []
    for ch in channels:
        base = ch["type"]
        if base in NAMED_TYPES:
            base = "%s:%s" % (base, ch["name"])
        key = "%s@%d" % (base, ch.get("head", 0))
        n = seen.get(key, 0)
        seen[key] = n + 1
        keys.append(key if n == 0 else "%s#%d" % (key, n))
    return keys


def mix(color, available):
    """Bildet eine Farbe auf die Farbkanäle ab, die ein Gerät tatsächlich hat.

    color: r, g, b, w, a, uv (0-255) und optional rgb = Ersatzfarbe für reine RGB-Geräte.
    """
    c = {k: to_int(color.get(k), 0, 255) for k in ("r", "g", "b", "w", "a", "uv")}
    r, g, b = c["r"], c["g"], c["b"]
    missing = any(c[k] and t not in available
                  for k, t in (("w", "white"), ("a", "amber"), ("uv", "uv")))
    fallback = color.get("rgb")
    if missing and isinstance(fallback, (list, tuple)) and len(fallback) == 3:
        r, g, b = (to_int(x, 0, 255) for x in fallback)
    else:
        if "white" not in available:
            r, g, b = r + c["w"], g + c["w"], b + c["w"]
        if "amber" not in available:
            r, g = r + c["a"], g + c["a"] // 2
    mixed = {"red": r, "green": g, "blue": b, "white": c["w"], "amber": c["a"], "uv": c["uv"]}
    return {t: min(255, v) for t, v in mixed.items() if t in available}


def validate_profile(data):
    """Prüft ein Profil und gibt eine bereinigte Kopie zurück."""
    if not isinstance(data, dict):
        raise ValueError("Profil muss ein JSON-Objekt sein")
    name = str(data.get("name", "")).strip()
    if not name:
        raise ValueError("Gerätename fehlt")
    manufacturer = str(data.get("manufacturer", "")).strip() or "Unbekannt"
    modes_in = data.get("modes")
    if not isinstance(modes_in, list) or not modes_in:
        raise ValueError("Mindestens ein DMX-Modus ist nötig")
    modes, mode_names = [], set()
    for i, mode in enumerate(modes_in):
        if not isinstance(mode, dict) or not isinstance(mode.get("channels"), list):
            raise ValueError("Modus %d ist ungültig" % (i + 1))
        mode_name = str(mode.get("name", "")).strip() or "%d Kanal" % len(mode["channels"])
        base_name, n = mode_name, 2
        while mode_name in mode_names:
            mode_name, n = "%s (%d)" % (base_name, n), n + 1
        mode_names.add(mode_name)
        if not 1 <= len(mode["channels"]) <= 512:
            raise ValueError("Modus „%s“ braucht 1 bis 512 Kanäle" % mode_name)
        channels = []
        for j, ch in enumerate(mode["channels"]):
            if not isinstance(ch, dict):
                raise ValueError("Kanal %d in „%s“ ist ungültig" % (j + 1, mode_name))
            type_ = ch.get("type", "other")
            if type_ not in CHANNEL_TYPES:
                raise ValueError("Unbekannte Kanalart „%s“" % type_)
            out = {"name": str(ch.get("name", "")).strip() or "Kanal %d" % (j + 1),
                   "type": type_}
            head = to_int(ch.get("head"), 0, 255)
            default = to_int(ch.get("default"), 0, 255)
            if head:
                out["head"] = head
            if default:
                out["default"] = default
            if type_ == "pt_speed":
                out["fast"] = to_int(ch.get("fast"), 0, 255)
            ranges = []
            for r in ch.get("ranges") or []:
                if isinstance(r, (list, tuple)) and len(r) == 3:
                    low, high = to_int(r[0], 0, 255), to_int(r[1], 0, 255)
                    ranges.append([min(low, high), max(low, high), str(r[2])[:120]])
            if ranges:
                out["ranges"] = ranges
            channels.append(out)
        modes.append({"name": mode_name, "channels": channels})
    type_ = data.get("type")
    profile = {
        "id": slug(str(data.get("id") or "%s %s" % (manufacturer, name))),
        "manufacturer": manufacturer[:80],
        "name": name[:80],
        "type": type_ if type_ in DEVICE_TYPES else "other",
        "modes": modes,
    }
    # Namen der Farbbereiche (head 0, 1, ...), z. B. Innen und Außen bei einem Moving Head
    zones = data.get("zones")
    if isinstance(zones, list) and zones:
        profile["zones"] = [str(z).strip()[:30] or "Bereich %d" % (i + 1)
                            for i, z in enumerate(zones[:32])]
    for key, fallback in (("panRange", 540), ("tiltRange", 270)):
        if profile["type"] == "movinghead" or data.get(key):
            profile[key] = to_int(data.get(key), 1, 1440, fallback) or fallback
    return profile


class Library:
    """Eingebaute Profile (schreibgeschützt) und eigene Profile."""

    def __init__(self, builtin_dir, user_dir):
        self.user_dir = Path(user_dir)
        self.profiles = {}
        self.errors = []
        self._load(Path(builtin_dir), True)
        self._load(self.user_dir, False)

    def _load(self, directory, builtin):
        if not directory.is_dir():
            return
        for path in sorted(directory.glob("*.json")):
            try:
                profile = validate_profile(json.loads(path.read_text(encoding="utf-8")))
            except (OSError, ValueError) as e:
                self.errors.append("%s: %s" % (path.name, e))
                continue
            if not builtin and self.profiles.get(profile["id"], {}).get("builtin"):
                continue
            profile["builtin"] = builtin
            self.profiles[profile["id"]] = profile

    def get(self, profile_id):
        return self.profiles.get(profile_id)

    def list(self):
        return sorted(self.profiles.values(),
                      key=lambda p: (p["manufacturer"].lower(), p["name"].lower()))

    def save(self, data, replace_id=None):
        """Speichert ein eigenes Profil. Ohne replace_id wird nie etwas überschrieben."""
        profile = validate_profile(data)
        if replace_id:
            old = self.profiles.get(replace_id)
            if not old or old["builtin"]:
                raise ValueError("Dieses Profil kann nicht geändert werden")
            profile["id"] = replace_id
        else:
            base, n = profile["id"], 2
            while profile["id"] in self.profiles:
                profile["id"], n = "%s-%d" % (base, n), n + 1
        atomic_write(self.user_dir / (profile["id"] + ".json"), profile)
        profile["builtin"] = False
        self.profiles[profile["id"]] = profile
        return profile

    def delete(self, profile_id):
        profile = self.profiles.get(profile_id)
        if not profile or profile["builtin"]:
            raise ValueError("Dieses Profil kann nicht gelöscht werden")
        try:
            (self.user_dir / (profile_id + ".json")).unlink()
        except FileNotFoundError:
            pass
        del self.profiles[profile_id]
