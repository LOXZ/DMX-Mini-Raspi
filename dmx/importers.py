"""Import von Geräteprofilen: eigenes JSON, QLC+ (.qxf), Open Fixture Library."""
import json
import re
import xml.etree.ElementTree as ET

from .fixtures import to_int, validate_profile

OPEN_WORDS = re.compile(r"\b(open|no strobe|no function|off)\b|offen|ohne funktion", re.I)

QLC_PRESETS = {
    "IntensityMasterDimmer": "dimmer", "IntensityDimmer": "dimmer",
    "IntensityMasterDimmerFine": "dimmer_fine", "IntensityDimmerFine": "dimmer_fine",
    "IntensityRed": "red", "IntensityGreen": "green", "IntensityBlue": "blue",
    "IntensityWhite": "white", "IntensityAmber": "amber", "IntensityUV": "uv",
    "PositionPan": "pan", "PositionPanFine": "pan_fine",
    "PositionTilt": "tilt", "PositionTiltFine": "tilt_fine",
    "SpeedPanTiltFastSlow": "pt_speed", "SpeedPanTiltSlowFast": "pt_speed",
    "ColorMacro": "color_macro", "ColorWheel": "color_macro",
}
COLOR_NAMES = {"red": "red", "green": "green", "blue": "blue", "white": "white",
               "warm white": "white", "cold white": "white", "amber": "amber", "uv": "uv"}


def import_profile(filename, content):
    """Erkennt das Format und gibt ein geprüftes Profil zurück."""
    text = content.lstrip("\ufeff").strip()
    try:
        if filename.lower().endswith(".qxf") or text.startswith("<"):
            return validate_profile(from_qlc(text))
        data = json.loads(text)
        if isinstance(data, dict) and ("availableChannels" in data or "templateChannels" in data):
            return validate_profile(from_ofl(data))
        if isinstance(data, dict):
            data.pop("id", None)
        return validate_profile(data)
    except ET.ParseError as e:
        raise ValueError("Ungültige XML-Datei: %s" % e)
    except json.JSONDecodeError as e:
        raise ValueError("Ungültige JSON-Datei: %s" % e)
    except (AttributeError, TypeError, KeyError, IndexError) as e:
        raise ValueError("Datei hat nicht den erwarteten Aufbau (%s)" % type(e).__name__)


def _default_for(type_, ranges):
    """Sinnvoller Grundwert: Position mittig, Shutter offen, sonst 0."""
    if type_ in ("pan", "tilt"):
        return 128
    if type_ == "strobe" and ranges:
        for low, _high, label in ranges:
            if OPEN_WORDS.search(label) and "closed" not in label.lower():
                return low
    return 0


# ---------------------------------------------------------------- QLC+

def _local(element):
    return element.tag.rsplit("}", 1)[-1]


def _children(element, name):
    return [c for c in element if _local(c) == name]


def _text(element, name, default=""):
    for c in _children(element, name):
        return (c.text or "").strip()
    return default


def _qlc_channel(element):
    name = element.get("Name", "Kanal")
    preset = element.get("Preset", "")
    group, fine = "", False
    for g in _children(element, "Group"):
        group, fine = (g.text or "").strip(), g.get("Byte") == "1"
    colour = _text(element, "Colour").lower()
    lower = name.lower()
    type_ = QLC_PRESETS.get(preset)
    if preset.startswith("ShutterStrobe"):
        type_ = "strobe"
    if not type_:
        if not group and preset.startswith("Intensity"):
            type_ = "other"
        elif group == "Pan":
            type_ = "pan_fine" if fine else "pan"
        elif group == "Tilt":
            type_ = "tilt_fine" if fine else "tilt"
        elif group == "Intensity":
            if fine:
                type_ = "dimmer_fine" if "dim" in lower else "other"
            elif colour in COLOR_NAMES:
                type_ = COLOR_NAMES[colour]
            elif colour in ("", "generic") and ("dim" in lower or "intens" in lower or "master" in lower):
                type_ = "dimmer"
            else:
                type_ = "other"
        elif group == "Speed" and ("pan" in lower or "tilt" in lower or "move" in lower):
            type_ = "pt_speed"
        elif group == "Shutter":
            type_ = "strobe"
        elif group == "Colour":
            type_ = "color_macro"
        elif group == "Effect":
            type_ = "effect"
        else:
            type_ = "other"
    ranges, open_value = [], None
    for cap in _children(element, "Capability"):
        low = to_int(cap.get("Min"), 0, 255)
        high = to_int(cap.get("Max"), 0, 255, 255)
        ranges.append([low, high, (cap.text or "").strip()])
        if open_value is None and cap.get("Preset") == "ShutterOpen":
            open_value = low
    out = {"name": name, "type": type_, "ranges": ranges,
           "default": open_value if type_ == "strobe" and open_value is not None
           else _default_for(type_, ranges)}
    if type_ == "pt_speed":
        out["fast"] = 255 if preset == "SpeedPanTiltSlowFast" else 0
    return out


def from_qlc(text):
    root = ET.fromstring(text)
    if _local(root) != "FixtureDefinition":
        raise ValueError("Das ist keine QLC+-Gerätedatei")
    channels = {c.get("Name"): _qlc_channel(c) for c in _children(root, "Channel")}
    modes, pan, tilt = [], 0, 0
    for physical_parent in [root] + _children(root, "Mode"):
        for physical in _children(physical_parent, "Physical"):
            for focus in _children(physical, "Focus"):
                pan = pan or to_int(focus.get("PanMax"), 0, 1440)
                tilt = tilt or to_int(focus.get("TiltMax"), 0, 1440)
    for mode in _children(root, "Mode"):
        heads = {}
        for index, head in enumerate(_children(mode, "Head")):
            for c in _children(head, "Channel"):
                heads[to_int(c.text, 0, 511)] = index
        entries = sorted(_children(mode, "Channel"), key=lambda c: to_int(c.get("Number"), 0, 511))
        result = []
        for number, entry in enumerate(entries):
            name = (entry.text or "").strip()
            channel = dict(channels.get(name) or {"name": name, "type": "other"})
            channel["head"] = heads.get(number, 0)
            result.append(channel)
        if result:
            modes.append({"name": mode.get("Name", ""), "channels": result})
    kind = _text(root, "Type")
    types = {"Moving Head": "movinghead", "Color Changer": "par", "LED Bar (Beams)": "bar",
             "LED Bar (Pixels)": "bar", "Hazer": "hazer", "Smoke": "hazer"}
    device_type = types.get(kind, "other")
    if device_type == "hazer":
        for mode in modes:
            mode["channels"][0]["type"] = "haze"
    return {"manufacturer": _text(root, "Manufacturer"), "name": _text(root, "Model"),
            "type": device_type, "panRange": pan, "tiltRange": tilt, "modes": modes}


# ---------------------------------------------------------------- Open Fixture Library

def _capabilities(channel):
    if "capabilities" in channel:
        return channel["capabilities"] or []
    return [channel["capability"]] if "capability" in channel else []


def _degrees(value):
    match = re.match(r"\s*(-?\d+(?:\.\d+)?)\s*deg", str(value))
    return float(match.group(1)) if match else None


def _ofl_channel(name, channel):
    caps = _capabilities(channel)
    main = next((c for c in caps if c.get("type") not in ("NoFunction", None)), {})
    kind = main.get("type")
    out = {"name": name, "type": "other"}
    if kind == "Intensity":
        out["type"] = "dimmer"
    elif kind == "ColorIntensity":
        out["type"] = COLOR_NAMES.get(str(main.get("color", "")).lower(), "other")
    elif kind == "Pan":
        out["type"] = "pan"
    elif kind == "Tilt":
        out["type"] = "tilt"
    elif kind == "PanTiltSpeed":
        out["type"] = "pt_speed"
        out["fast"] = 255 if str(main.get("speedStart", "")).startswith("slow") else 0
    elif kind in ("ShutterStrobe", "StrobeSpeed"):
        out["type"] = "strobe"
    elif kind in ("ColorPreset", "WheelSlot") and ("olor" in name or "olour" in name):
        out["type"] = "color_macro"
    elif kind in ("Effect", "EffectSpeed"):
        out["type"] = "effect"
    elif kind in ("Fog", "FogOutput"):
        out["type"] = "haze"

    # DMX-Werte liegen bei 16-Bit-Kanälen in feiner Auflösung vor
    resolution = str(channel.get("dmxValueResolution", ""))
    bits = int(resolution[:-3]) if resolution.endswith("bit") else \
        8 * (1 + len(channel.get("fineChannelAliases") or []))
    shift = max(0, bits - 8)
    ranges, open_value = [], None
    for cap in caps:
        span = cap.get("dmxRange")
        if not span:
            continue
        label = cap.get("comment") or cap.get("effectName") or cap.get("shutterEffect") \
            or cap.get("type", "")
        low = span[0] >> shift
        ranges.append([low, span[1] >> shift, str(label)])
        if open_value is None and cap.get("shutterEffect") == "Open":
            open_value = low
    default = channel.get("defaultValue")
    if isinstance(default, str) and default.endswith("%"):
        default = round(float(default[:-1]) * 2.55)
    elif isinstance(default, int):
        default >>= shift
    elif out["type"] == "strobe" and open_value is not None:
        default = open_value
    else:
        default = _default_for(out["type"], ranges)
    out["default"] = default
    out["ranges"] = ranges if len(ranges) > 1 else []
    return out


def _flatten(value):
    if isinstance(value, list):
        return [x for item in value for x in _flatten(item)]
    return [] if value is None else [value]


def _pixel_keys(matrix):
    if "pixelKeys" in matrix:
        return [str(k) for k in _flatten(matrix["pixelKeys"])]
    x, y, z = (to_int(n, 1, 512, 1) for n in matrix.get("pixelCount", [1, 1, 1]))
    if x * y * z > 512:
        raise ValueError("Pixel-Matrix ist zu groß")
    if (x > 1) + (y > 1) + (z > 1) <= 1:
        return [str(i + 1) for i in range(x * y * z)]
    return ["(%d, %d, %d)" % (i + 1, j + 1, k + 1)
            for k in range(z) for j in range(y) for i in range(x)]


def from_ofl(data):
    available = data.get("availableChannels") or {}
    templates = data.get("templateChannels") or {}
    matrix = data.get("matrix") or {}
    pan, tilt = 0, 0
    for channel in available.values():
        for cap in _capabilities(channel):
            start, end = _degrees(cap.get("angleStart")), _degrees(cap.get("angleEnd"))
            if start is None or end is None:
                continue
            if cap.get("type") == "Pan":
                pan = max(pan, abs(end - start))
            elif cap.get("type") == "Tilt":
                tilt = max(tilt, abs(end - start))

    fine = {}
    for name, channel in available.items():
        for alias in channel.get("fineChannelAliases") or []:
            fine[alias] = name

    modes = []
    for mode in data.get("modes") or []:
        entries = []  # (Kanalname, Pixel-Index)
        for item in mode.get("channels") or []:
            if not isinstance(item, dict):
                entries.append((item, 0, None))
                continue
            repeat = item.get("repeatFor")
            if isinstance(repeat, list):
                keys = [str(k) for k in repeat]
            elif repeat == "eachPixelGroup":
                keys = list((matrix.get("pixelGroups") or {}).keys())
            elif repeat == "eachPixelABC":
                keys = sorted(_pixel_keys(matrix))
            else:
                keys = _pixel_keys(matrix)
            names = item.get("templateChannels") or []
            if item.get("channelOrder") == "perChannel":
                pairs = [(t, i, k) for t in names for i, k in enumerate(keys)]
            else:
                pairs = [(t, i, k) for i, k in enumerate(keys) for t in names]
            if len(pairs) > 512:
                raise ValueError("Modus hat mehr als 512 Kanäle")
            for template, index, key in pairs:
                name = None if template is None else template.replace("$pixelKey", key)
                entries.append((name, index, template))

        channels = []
        for name, head, template in entries:
            if name is None:
                channels.append({"name": "Unbenutzt", "type": "other"})
                continue
            definition, source = available.get(name), name
            if definition is None and template in templates:
                definition = templates[template]
            if definition is None:
                # Feinkanal (direkt oder aus einer Vorlage)
                coarse = fine.get(name)
                base = available.get(coarse) if coarse else None
                if base is None:
                    for t_name, t_def in templates.items():
                        for alias in t_def.get("fineChannelAliases") or []:
                            pattern = re.escape(alias).replace(re.escape("$pixelKey"), ".+")
                            if re.fullmatch(pattern, name):
                                base, coarse = t_def, t_name
                if base is not None:
                    kind = _ofl_channel(coarse, base)["type"]
                    kind = kind + "_fine" if kind in ("pan", "tilt", "dimmer") else "other"
                    channels.append({"name": name, "type": kind, "head": head})
                    continue
                channels.append({"name": name, "type": "other", "head": head})
                continue
            channel = _ofl_channel(source, definition)
            channel["head"] = head
            channels.append(channel)
        modes.append({"name": mode.get("name", ""), "channels": channels})

    categories = data.get("categories") or []
    device_type = "other"
    for category, kind in (("Moving Head", "movinghead"), ("Hazer", "hazer"), ("Smoke", "hazer"),
                           ("Pixel Bar", "bar"), ("Color Changer", "par")):
        if category in categories:
            device_type = kind
            break
    return {"manufacturer": str(data.get("manufacturerKey") or "Import").replace("-", " ").title(),
            "name": data.get("name", ""), "type": device_type,
            "panRange": pan, "tiltRange": tilt, "modes": modes}
