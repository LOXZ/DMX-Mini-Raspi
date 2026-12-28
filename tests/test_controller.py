"""Tests ohne Hardware: python3 -m unittest discover -s tests"""
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from dmx import output  # noqa: E402
from dmx.engine import FLASH_HOLD, Engine, position  # noqa: E402
from dmx.fixtures import Library, channel_keys, mix  # noqa: E402
from dmx.importers import import_profile  # noqa: E402
from dmx.server import App, make_server  # noqa: E402
from dmx.store import (Store, build_rig, clean_colorfx, clean_program, clean_schedule,  # noqa: E402
                       clean_stage)

ROOT = Path(__file__).resolve().parent.parent
MH, PAR, BAR = "mh1", "par1", "bar1"


class Clock:
    now = 1000.0

    def __call__(self):
        return self.now


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.library = Library(ROOT / "fixtures", Path(self.tmp.name) / "fixtures")
        self.store = Store(self.tmp.name, self.library)
        self.clock = Clock()
        self.engine = Engine(self.store, self.library, self.clock)
        self.noon = time.struct_time((2026, 12, 21, 12, 0, 0, 0, 355, 0))

    def step(self, seconds=0.0):
        self.clock.now += seconds
        self.engine.tick(self.noon)
        return self.engine.frame

    def channels(self, address, count):
        """Kanäle ab DMX-Adresse (1-basiert)."""
        return list(self.engine.frame[address - 1:address - 1 + count])

    def fx(self, key, slot, devices, **settings):
        """Gruppeneffekt wie aus der Oberfläche starten."""
        if slot == "color":
            program = {"effect": "rainbow", "period": 4, "spread": 1, "segments": True,
                       "brightness": 255, "colors": [{"r": 255}, {"b": 255}]}
        else:
            program = {"shape": "circle", "period": 12, "panSize": 54, "tiltSize": 22,
                       "phase": 0, "angle": 0, "mirror": False, "waypoints": []}
        program.update(settings, devices=devices)
        return self.engine.set_fx(key, slot, program)

    def program(self, **data):
        """Gespeichertes Programm anlegen."""
        show = self.store.show
        program = clean_program(dict({"name": data.get("id", "p")}, **data),
                                [d["id"] for d in show["devices"]], [s["id"] for s in show["scenes"]])
        self.store.put("programs", program)
        return program["id"]

    def scene(self, scene_id, ids, fade=0):
        """Jetziges Licht dieser Geräte als Stimmung speichern."""
        self.store.put("scenes", dict(self.engine.capture(ids), id=scene_id, name=scene_id, fade=fade))

    def ids(self):
        return sorted(r["id"] for r in self.engine.running)


class ProfileTests(Base):
    def test_builtin_footprints_match_manuals(self):
        sizes = {p["id"]: [len(m["channels"]) for m in p["modes"]] for p in self.library.list()}
        self.assertEqual(sizes["cameo-root-par-6"], [9, 12, 7, 6, 5, 5, 3])
        self.assertEqual(sizes["fun-generation-led-barbara-16"], [24, 5, 3, 2])
        self.assertEqual(sizes["stairville-sonicpulse-mh-wash-1208"], [19, 10])
        self.assertEqual(sizes["stairville-afh-600-dmx-hazer"], [1])
        self.assertEqual(self.library.errors, [])

    def test_channel_keys_are_unique(self):
        for profile in self.library.list():
            for mode in profile["modes"]:
                keys = channel_keys(mode["channels"])
                self.assertEqual(len(keys), len(set(keys)), (profile["id"], mode["name"]))

    def test_mix_for_rgb_only_and_full_fixtures(self):
        warm = {"w": 180, "a": 255, "rgb": [255, 140, 45]}
        self.assertEqual(mix(warm, ("red", "green", "blue")), {"red": 255, "green": 140, "blue": 45})
        full = mix(warm, ("red", "green", "blue", "white", "amber", "uv"))
        self.assertEqual((full["red"], full["white"], full["amber"]), (0, 180, 255))

    def test_user_profiles_never_overwrite(self):
        data = {"manufacturer": "Cameo", "name": "ROOT PAR 6",
                "modes": [{"name": "a", "channels": [{"type": "dimmer"}]}]}
        saved = self.library.save(data)
        self.assertEqual(saved["id"], "cameo-root-par-6-2")
        with self.assertRaises(ValueError):
            self.library.save(data, "cameo-root-par-6")
        with self.assertRaises(ValueError):
            self.library.delete("cameo-root-par-6")


class EngineTests(Base):
    def test_default_patch_is_dark_and_has_no_overlap(self):
        self.assertEqual(len(self.store.show["devices"]), 15)
        used = set()
        for model in self.engine.models.values():
            span = set(range(model.address, model.address + len(model.keys)))
            self.assertFalse(used & span)
            used |= span
        frame = self.step()
        # Nur Pan/Tilt der Moving Heads stehen nicht auf 0
        self.assertEqual([i + 1 for i, v in enumerate(frame) if v], [251, 253, 271, 273])

    def test_color_switches_dimmer_on_and_master_scales(self):
        self.engine.set_color([PAR, BAR], {"r": 200})
        self.step()
        self.assertEqual(self.channels(1, 3), [255, 0, 200])
        self.assertEqual(self.channels(101, 3), [200, 0, 0])
        self.engine.set_master(128)
        self.step()
        self.assertEqual(self.channels(1, 3), [128, 0, 200])  # nur der Dimmer
        self.assertEqual(self.channels(101, 1), [100])  # ohne Dimmer die Farben
        self.engine.set_blackout(True)
        self.step()
        self.assertEqual(self.channels(1, 1), [0])
        self.assertEqual(self.channels(101, 1), [0])

    def test_scene_fade(self):
        self.engine.set_color([PAR], {"b": 200})
        self.scene("s", [PAR, MH], fade=10)
        self.engine.set_color([PAR], {"r": 100})
        self.engine.set_position([MH], 1, 1)
        self.engine.recall_scene("s")
        self.step(5)
        self.assertEqual(self.channels(3, 1), [50])
        self.assertEqual(self.channels(5, 1), [100])
        self.step(6)
        self.assertEqual((self.channels(3, 1), self.channels(5, 1)), ([0], [200]))
        self.assertAlmostEqual(position(self.engine.values[MH], "pan@0", "pan_fine@0"),
                               128 * 256 / 65535, places=3)

    def test_chase_loops(self):
        self.engine.start("ambient")
        seen = []
        for _ in range(4):
            self.step(0)
            self.step(8.1)  # Überblendung fertig
            seen.append(tuple(self.channels(1, 9)))
            self.step(19.9)  # Rest der Haltezeit
        self.assertEqual(len(set(seen[:3])), 3)
        self.assertEqual(seen[0], seen[3])

    def test_manual_change_releases_only_that_device(self):
        self.fx("par", "color", [PAR, "par2"])
        self.engine.set_color([PAR], {"g": 255})
        self.step(3)
        self.assertEqual(self.channels(3, 3), [0, 255, 0])
        self.assertEqual(self.ids(), ["fx:par:color"])
        self.assertIn(PAR, self.engine.running[0]["released"])
        self.assertTrue(any(self.channels(11, 9)[2:5]))
        self.engine.stop("fx:par:color")
        self.step()
        # Grundzustand kehrt zurück: das Gerät blieb an, der Effekt hatte nur die Farben
        self.assertEqual(self.channels(11, 1), [255])
        self.assertEqual(self.channels(13, 6), [0] * 6)

    def test_newer_light_program_wins(self):
        self.program(id="e1", kind="effect", effect="rainbow", period=5, devices=[PAR, BAR])
        self.program(id="m", kind="move", shape="circle", period=5, devices=[MH])
        self.program(id="e2", kind="effect", effect="pulse", period=5, devices=[PAR, BAR],
                     colors=[{"r": 255}])
        for program_id in ("e1", "m", "e2"):
            self.engine.start(program_id)
        self.assertEqual(self.ids(), ["e2", "m"])
        # Ein Gruppeneffekt übernimmt nur seine Geräte
        self.fx("par", "color", [PAR])
        self.assertEqual(self.ids(), ["e2", "fx:par:color", "m"])
        self.assertEqual(next(r for r in self.engine.running if r["id"] == "e2")["released"], {PAR})

    def test_effect_follows_brightness_and_switches_dark_devices_on(self):
        red = [{"r": 255}]
        self.fx("par", "color", [PAR], effect="colorfade", colors=red, spread=0)
        self.fx("bar", "color", [BAR], effect="colorfade", colors=red, spread=0)
        self.step()
        self.assertEqual(self.channels(1, 3), [255, 0, 255])  # dunkles Gerät geht an
        self.assertEqual(self.channels(101, 3), [255, 0, 0])
        self.engine.set_level([PAR, BAR], 128)
        self.step(1)
        self.assertEqual(self.channels(1, 3), [128, 0, 255])
        self.assertEqual(self.channels(101, 3), [128, 0, 0])  # ohne Dimmer die Farben
        self.assertEqual(self.ids(), ["fx:bar:color", "fx:par:color"])  # Effekte laufen weiter
        self.engine.set_level([PAR], 0)
        self.fx("par", "color", [PAR], effect="rainbow")  # Ändern lässt es dunkel
        self.step()
        self.assertEqual(self.channels(1, 1), [0])

    def test_effect_off_keeps_colors_and_fixed_color_ends_effect(self):
        self.fx("bar", "color", [BAR, "bar2"], period=10)
        frozen = self.step(2.5)[100:124]
        self.engine.fx_off([BAR], "color")
        self.step(3)
        self.assertEqual(self.engine.frame[100:124], frozen)
        self.assertEqual(self.engine.running[0]["released"], {BAR})
        self.engine.set_color(["bar2"], {"g": 255})
        self.assertEqual(self.engine.running, [])

    def test_scene_brings_its_effects_and_movement(self):
        self.fx("par", "color", [PAR, "par2"], effect="pulse")
        self.fx("movinghead", "move", [MH])
        self.scene("fx", [PAR, "par2", MH])
        self.assertEqual(sorted(e["slot"] for e in self.store.find("scenes", "fx")["fx"]),
                         ["color", "move"])
        self.engine.all_off()
        self.engine.recall_scene("fx")
        self.assertEqual(self.ids(), ["fx:movinghead:move", "fx:par:color"])
        self.assertEqual(self.engine.scene, "fx")
        # Abendblau enthält keine Moving Heads, deren Bewegung läuft weiter
        self.engine.recall_scene("blue")
        self.assertEqual(self.ids(), ["fx:movinghead:move"])
        self.fx("movinghead", "move", [MH], shape="eight")
        self.assertIsNone(self.engine.scene)

    def test_chase_runs_scene_effects_until_the_next_step(self):
        self.fx("par", "color", [PAR])
        self.scene("fx", [PAR])
        self.program(id="c", kind="chase", steps=[{"scene": "fx", "hold": 1, "fade": 0},
                                                  {"scene": "blue", "hold": 1, "fade": 0}])
        self.engine.recall_scene("warm")
        self.engine.start("c")
        self.assertIsNone(self.engine.scene)
        self.step()
        self.assertEqual(self.ids(), ["c", "chase:c:par:color"])
        self.step(1.05)
        self.assertEqual(self.ids(), ["c"])
        self.step(1.05)
        self.assertEqual(self.ids(), ["c", "chase:c:par:color"])
        self.assertEqual(self.engine.snapshot()["running"], [{"id": "c", "released": []}])
        self.engine.stop("c")
        self.assertEqual(self.engine.running, [])

    def test_flash_buttons_only_while_held(self):
        self.engine.set_color([PAR], {"r": 255})
        self.engine.set_blackout(True)
        self.engine.set_flash("white", True)
        self.step()
        self.assertEqual(self.channels(1, 1) + self.channels(101, 3), [255, 255, 255, 255])
        self.engine.set_flash("white", False)
        self.step()
        self.assertEqual(self.channels(1, 1), [0])
        self.engine.set_blackout(False)
        self.engine.set_flash("black", True)
        self.step()
        self.assertEqual(self.channels(1, 1), [0])
        self.step(FLASH_HOLD + 1)  # ohne Bestätigung vom Browser geht es von selbst aus
        self.assertEqual(self.channels(1, 1), [255])
        self.engine.set_flash("strobe", True)
        seen = {self.step(0.03)[0] for _ in range(12)}
        self.assertEqual(seen, {0, 255})
        self.engine.set_flash("strobe", False)
        self.engine.set_flash("haze", True)
        self.assertEqual(self.step()[300], 255)
        self.engine.set_flash("haze", False)
        self.assertEqual(self.step()[300], 0)

    def test_identify_blinks_white(self):
        self.assertTrue(self.engine.identify(PAR))
        self.assertFalse(self.engine.identify("fehlt"))
        self.step()
        self.assertEqual(self.channels(1, 1), [255])
        self.step(0.3)
        self.assertEqual(self.channels(1, 1), [0])
        self.step(5)
        self.assertEqual(self.channels(1, 9), [0] * 9)
        self.assertNotIn(PAR, self.engine.identifying)

    def test_every_effect_renders(self):
        for effect in ("rainbow", "colorfade", "runner", "pulse"):
            for segments in (True, False):
                program = clean_program(
                    {"id": "e", "name": "e", "kind": "effect", "effect": effect, "period": 4,
                     "segments": segments, "spread": 1, "colors": [{"r": 255}, {"b": 255}],
                     "devices": [PAR, BAR, MH]}, [PAR, BAR, MH], [])
                self.store.put("programs", program)
                self.engine.start("e")
                frames = {self.step(0.7)[:200] for _ in range(6)}
                self.assertGreater(len(frames), 1, (effect, segments))
                self.assertEqual(self.channels(250 + 6, 1), [255])  # MH-Dimmer

    def test_custom_steps_effect(self):
        red, blue = {"r": 255}, {"b": 255}
        steps = [{"color": red, "hold": 1, "fade": 1}, {"color": blue, "hold": 2, "fade": 0}]
        self.fx("bar", "color", [BAR], effect="steps", steps=steps, spread=0, period=None)
        program = self.engine.running[0]["program"]
        self.assertEqual(program["period"], 4)  # ohne Tempo dauert eine Runde so lange wie die Schritte
        self.assertEqual([c for c in program["colors"]], [s["color"] for s in program["steps"]])
        self.step(0.5)
        self.assertEqual(self.channels(101, 3), [255, 0, 0])  # zeigen
        self.step(1)
        self.assertEqual(self.channels(101, 3), [128, 0, 128])  # mitten im Überblenden
        self.step(1)
        self.assertEqual(self.channels(101, 3), [0, 0, 255])
        self.step(1.5)
        self.assertEqual(self.channels(101, 3), [255, 0, 0])  # hart zurück zum Anfang
        self.fx("bar", "color", [BAR], effect="steps", steps=steps, spread=0, period=2)
        self.step(1.25)  # doppeltes Tempo: die Stelle in der Runde bleibt, es geht schneller weiter
        self.assertEqual(self.channels(101, 3), [0, 0, 255])

    def test_inner_and_outer_zone_of_the_moving_head(self):
        self.assertEqual(self.library.get("stairville-sonicpulse-mh-wash-1208")["zones"],
                         ["Innen", "Außen"])
        self.engine.set_color([MH], {"b": 255})
        self.engine.set_color([MH], {"r": 255}, head=1)  # nur außen (LED 2)
        self.step()
        inner, outer = self.channels(261, 4), self.channels(265, 4)
        self.assertEqual(inner, [0, 0, 255, 0])
        self.assertEqual(outer, [255, 0, 0, 0])
        self.engine.set_color([MH], {"g": 255}, head=0)  # nur innen (LED 1)
        self.step()
        self.assertEqual(self.channels(261, 4), [0, 255, 0, 0])
        self.assertEqual(self.channels(265, 4), [255, 0, 0, 0])

    def test_brightness_and_black_per_zone(self):
        self.engine.set_color([MH], {"r": 255, "w": 200})
        self.engine.set_level([MH], 64, head=0)  # innen 25 %
        self.step()
        self.assertEqual(self.channels(261, 4), [64, 0, 0, 50])
        self.assertEqual(self.channels(265, 4), [255, 0, 0, 200])
        self.assertEqual(self.channels(256, 1), [255])  # Dimmer des Kopfs bleibt
        self.scene("zwei", [MH])
        self.engine.set_color([MH], {}, head=1)  # außen schwarz
        self.engine.set_level([MH], 255, head=0)
        self.step()
        self.assertEqual(self.channels(261, 4), [255, 0, 0, 200])
        self.assertEqual(self.channels(265, 4), [0, 0, 0, 0])
        self.engine.recall_scene("zwei")
        self.step()
        self.assertEqual(self.channels(261, 4), [64, 0, 0, 50])
        self.assertEqual(self.channels(265, 4), [255, 0, 0, 200])
        # eine ältere Stimmung ohne Bereichshelligkeit bringt beide Bereiche wieder auf voll
        self.store.show["scenes"][-1]["values"][MH] = {
            k: v for k, v in self.store.show["scenes"][-1]["values"][MH].items() if not k.startswith("zl")}
        self.engine.recall_scene("zwei")
        self.step()
        self.assertEqual(self.channels(261, 4), [255, 0, 0, 200])

    def test_direction_of_a_chase(self):
        pars = ["par%d" % i for i in range(1, 5)]
        steps = [{"color": {"r": 255}, "hold": 1, "fade": 0}, {"color": {}, "hold": 3, "fade": 0}]

        def lit_sequence(direction):
            self.engine.fx_off(pars, "color")
            # eigener Name, sonst macht der Effekt an der bisherigen Stelle der Runde weiter
            self.fx(direction, "color", pars, effect="steps", steps=steps, spread=1, period=4,
                    direction=direction)
            seen = []
            for _ in range(8):
                self.step(0.5 if not seen else 1)
                seen.append([p for p, a in zip(pars, (1, 11, 21, 31))
                             if self.channels(a + 2, 1) == [255]])  # Rot ist Kanal 3
            return [s[0] if len(s) == 1 else s for s in seen]

        self.assertEqual(lit_sequence("forward"), pars + pars)
        self.assertEqual(lit_sequence("backward"), pars[::-1] + pars[::-1])
        self.assertEqual(lit_sequence("bounce"), pars + pars[::-1])
        self.assertEqual(clean_program({"name": "x", "kind": "effect", "effect": "runner",
                                        "devices": [PAR], "direction": "quer"},
                                       [PAR], [])["direction"], "forward")

    def test_colorfx_validation(self):
        entry = clean_colorfx({"name": " Blitz ", "steps": [{"color": {"r": 300}, "hold": 2.5},
                                                             {"color": {}, "hold": -1, "fade": 9999}]})
        self.assertEqual(entry["name"], "Blitz")
        self.assertEqual(entry["steps"], [
            {"color": {"r": 255, "g": 0, "b": 0, "w": 0, "a": 0, "uv": 0}, "hold": 2.5, "fade": 0},
            {"color": {"r": 0, "g": 0, "b": 0, "w": 0, "a": 0, "uv": 0}, "hold": 0, "fade": 600}])
        for bad in ({"name": "x", "steps": []}, {"name": "", "steps": [{"color": {}, "hold": 1}]},
                    {"name": "x", "steps": [{"color": {}, "hold": 0, "fade": 0}]},
                    {"name": "x", "steps": [{"color": "rot", "hold": 1}]}):
            with self.assertRaises(ValueError):
                clean_colorfx(bad)
        self.assertEqual([e["name"] for e in self.store.show["colorfx"]], ["Feuer", "Blitze"])

    def test_old_config_gets_example_colorfx(self):
        show = dict(self.store.show)
        del show["colorfx"]
        (Path(self.tmp.name) / "show.json").write_text(json.dumps(show), encoding="utf-8")
        self.assertEqual(len(Store(self.tmp.name, self.library).show["colorfx"]), 2)

    def test_build_rig_addresses(self):
        par = {"profile": "cameo-root-par-6", "mode": "9 Kanal", "count": 3}
        bar = {"profile": "fun-generation-led-barbara-16", "mode": "24 Kanal", "count": 2}
        hazer = {"profile": "stairville-afh-600-dmx-hazer", "count": 1}
        tidy = build_rig([par, bar, hazer, {"profile": "weg", "count": 0}], self.library)
        self.assertEqual([(d["id"], d["name"], d["address"]) for d in tidy],
                         [("par1", "PAR 1", 1), ("par2", "PAR 2", 11), ("par3", "PAR 3", 21),
                          ("bar1", "Bar 1", 31), ("bar2", "Bar 2", 61), ("hz1", "Hazer 1", 91)])
        packed = build_rig([par, bar], self.library, tidy=False)
        self.assertEqual([d["address"] for d in packed], [1, 10, 19, 28, 52])
        with self.assertRaises(ValueError):
            build_rig([dict(bar, count=30)], self.library)  # mehr als 512 Kanäle
        with self.assertRaises(ValueError):
            build_rig([dict(par, count=0)], self.library)
        with self.assertRaises(ValueError):
            build_rig([{"profile": "gibt-es-nicht", "count": 1}], self.library)

    def test_new_rig_starts_over_and_keeps_a_backup(self):
        self.store.show["settings"]["driver"] = "sim"
        devices = build_rig([{"profile": "stairville-sonicpulse-mh-wash-1208", "count": 2}],
                            self.library)
        backup = self.store.new_rig(devices)
        self.assertTrue((Path(self.tmp.name) / backup).exists())
        show = self.store.show
        self.assertEqual([d["id"] for d in show["devices"]], ["mh1", "mh2"])
        self.assertEqual(show["scenes"], [])  # ohne Farblichter keine Farbstimmungen
        self.assertEqual(show["programs"], [])
        self.assertEqual([g["name"] for g in show["groups"]], ["Moving Heads"])
        self.assertEqual(show["settings"]["driver"], "sim")
        self.assertEqual(len(show["colorfx"]), 2)
        self.engine.refresh()
        self.step()

    def test_movement_shapes_stay_around_center(self):
        self.engine.set_position([MH, "mh2"], 0.5, 0.5)
        for shape in ("circle", "eight", "line"):
            self.fx("movinghead", "move", [MH, "mh2"], shape=shape)
            pans = []
            for _ in range(24):
                self.step(0.5)
                pans.append((self.channels(251, 1)[0] * 256 + self.channels(252, 1)[0]) / 65535)
            self.assertAlmostEqual(max(pans), 0.55, delta=0.004, msg=shape)
            self.assertAlmostEqual(min(pans), 0.45, delta=0.004, msg=shape)
        self.engine.stop()
        self.step()
        self.assertEqual(self.channels(251, 2), [128, 0])

    def test_waypoints_and_manual_takeover(self):
        program = clean_program(
            {"id": "w", "name": "w", "kind": "move", "shape": "points", "devices": [MH], "period": 10,
             "waypoints": [{MH: {"pan": 0, "tilt": 0}}, {MH: {"pan": 1, "tilt": 1}}]}, [MH], [])
        self.store.put("programs", program)
        self.engine.start("w")
        self.step(0)
        self.assertEqual(self.channels(251, 1), [0])
        self.step(5)
        self.assertEqual(self.channels(251, 1), [255])
        self.engine.set_position([MH], 0.5, 0.5)
        self.step(1)
        self.assertEqual(self.channels(251, 1), [128])
        self.assertEqual(self.engine.running, [])

    def test_hazer_interval_timeout_and_scene_isolation(self):
        self.engine.hazer_interval(True, every=100, duration=10, level=200)
        self.assertEqual(self.step(1)[300], 200)
        self.assertEqual(self.step(20)[300], 0)
        self.assertEqual(self.step(80)[300], 200)
        self.engine.set_blackout(True)
        self.assertEqual(self.step()[300], 200)
        self.assertNotIn("hz1", self.engine.capture(["hz1", PAR])["values"])
        self.step(180 * 60)
        self.assertEqual(self.engine.frame[300], 0)
        self.assertTrue(self.engine.hazer_status()["autoStopped"])

    def test_hazer_burst(self):
        self.engine.hazer_burst(5, 255)
        self.assertEqual(self.step(1)[300], 255)
        self.assertEqual(self.step(5)[300], 0)

    def test_schedule_fires_once(self):
        self.store.show["schedules"] = [clean_schedule(
            {"time": "12:00", "days": [0], "action": "scene", "target": "blue"}, ["blue"], [])]
        self.step()
        self.step(5)
        self.assertEqual(self.channels(5, 1), [255])
        self.engine.set_color([PAR], {"r": 255})
        self.step(1)
        self.assertEqual(self.channels(5, 1), [0])  # nicht erneut ausgelöst

    def test_restore_brings_back_light_but_not_hazer(self):
        self.engine.set_color([BAR], {"g": 90})
        self.engine.hazer_level(255)
        self.fx("movinghead", "move", [MH, "mh2"], shape="eight")
        self.engine.set_position(["mh2"], 0.2, 0.2)  # bleibt Teil der Bewegung
        self.engine.start("ambient")
        self.fx("solo", "color", ["par8"])
        self.engine.set_level(["par8"], 0)  # bewusst dunkel, bleibt es auch nach dem Neustart
        state = json.loads(json.dumps(self.engine.snapshot()))
        other = Engine(self.store, self.library, self.clock)
        other.restore(state)
        other.tick(self.noon)  # die Szenenfolge beginnt gerade erst zu überblenden
        self.assertEqual(other.frame[101], 90)
        self.assertEqual(other.frame[300], 0)
        self.assertEqual(sorted(r["id"] for r in other.running),
                         ["ambient", "fx:movinghead:move", "fx:solo:color"])
        self.assertEqual(other.frame[70], 0)  # Dimmer von PAR 8
        move = next(r for r in other.running if r.get("slot") == "move")
        self.assertEqual((move["program"]["shape"], move["program"]["devices"]), ("eight", [MH, "mh2"]))

    def test_invert_pan(self):
        self.store.find("devices", MH)["invertPan"] = True
        self.engine.refresh()
        self.engine.set_position([MH], 0, 0)
        self.step()
        self.assertEqual(self.channels(251, 3), [255, 255, 0])

    def test_deleting_references(self):
        self.fx("par", "color", [PAR])
        self.fx("movinghead", "move", [MH, "mh2"])
        self.scene("fx", [PAR, MH, "mh2"])
        self.store.show["waypoints"]["movinghead"] = [{MH: {"pan": 0, "tilt": 0}}]
        self.store.delete("devices", PAR)
        self.store.delete("devices", MH)
        self.assertNotIn(PAR, self.store.find("scenes", "warm")["values"])
        fx = self.store.find("scenes", "fx")["fx"]
        self.assertEqual([(e["slot"], e["program"]["devices"]) for e in fx], [("move", ["mh2"])])
        self.assertNotIn(PAR, self.store.find("groups", "par")["devices"])
        self.assertEqual(self.store.show["waypoints"]["movinghead"], [])
        self.store.delete("scenes", "warm")
        self.assertEqual(len(self.store.find("programs", "ambient")["steps"]), 2)
        self.store.delete("groups", "movinghead")
        self.assertNotIn("movinghead", self.store.show["waypoints"])

    def test_stage_places(self):
        stage = clean_stage({"room": {"width": 100, "depth": "6", "height": "x"},
                             "places": {PAR: {"x": 99, "z": -2, "y": 9, "yaw": -90, "tilt": 300,
                                              "hang": 1, "beam": 1},
                                        "unbekannt": {"x": 1}, MH: "kaputt"}}, [PAR, MH])
        self.assertEqual(stage["room"], {"width": 40, "depth": 6, "height": 4})
        self.assertEqual(stage["places"], {PAR: {"x": 20, "z": -2, "y": 4, "yaw": 270, "tilt": 180,
                                                 "hang": True, "beam": 2}})
        # Ältere Konfigurationen ohne Raum bekommen einen leeren Raum
        del self.store.show["stage"]
        self.store.save()
        loaded = Store(self.tmp.name, self.library).show["stage"]
        self.assertEqual(loaded, {"room": {"width": 10, "depth": 8, "height": 4}, "places": {}})
        # Ein gelöschtes Gerät verliert seinen Platz
        self.store.show["stage"] = clean_stage({"places": {PAR: {}, MH: {}}}, [PAR, MH])
        self.store.delete("devices", PAR)
        self.assertEqual(list(self.store.show["stage"]["places"]), [MH])

    def test_default_groups_by_kind(self):
        groups = {g["id"]: (g["name"], len(g["devices"])) for g in self.store.show["groups"]}
        self.assertEqual(groups, {"par": ("PARs", 8), "bar": ("LED-Bars", 4),
                                  "movinghead": ("Moving Heads", 2)})
        # Ältere Konfigurationen ohne Gruppen bekommen sie beim Laden
        del self.store.show["groups"]
        self.store.save()
        self.assertEqual(len(Store(self.tmp.name, self.library).show["groups"]), 3)

    def test_broken_config_is_kept_as_backup(self):
        (Path(self.tmp.name) / "show.json").write_text("{kaputt", encoding="utf-8")
        store = Store(self.tmp.name, self.library)
        self.assertIn("defekt", store.warning)
        self.assertEqual(len(list(Path(self.tmp.name).glob("show.json.defekt-*"))), 1)


QXF = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE FixtureDefinition>
<FixtureDefinition xmlns="http://www.qlcplus.org/FixtureDefinition">
 <Manufacturer>Acme</Manufacturer><Model>Spot 1</Model><Type>Moving Head</Type>
 <Channel Name="Pan" Preset="PositionPan"/>
 <Channel Name="Pan fine"><Group Byte="1">Pan</Group></Channel>
 <Channel Name="Tilt" Preset="PositionTilt"/>
 <Channel Name="Shutter"><Group Byte="0">Shutter</Group>
  <Capability Min="0" Max="31">Closed</Capability>
  <Capability Min="32" Max="63" Preset="ShutterOpen">Open</Capability></Channel>
 <Channel Name="Red"><Group Byte="0">Intensity</Group><Colour>Red</Colour></Channel>
 <Channel Name="Dim" Preset="IntensityMasterDimmer"/>
 <Mode Name="6ch">
  <Channel Number="1">Pan fine</Channel><Channel Number="0">Pan</Channel>
  <Channel Number="2">Tilt</Channel><Channel Number="3">Shutter</Channel>
  <Channel Number="4">Red</Channel><Channel Number="5">Dim</Channel>
 </Mode>
 <Physical><Focus Type="Head" PanMax="540" TiltMax="200"/></Physical>
</FixtureDefinition>"""

OFL = {
    "name": "Pixel Bar", "categories": ["Pixel Bar"],
    "matrix": {"pixelKeys": [[["1", "2"]]]},
    "availableChannels": {
        "Dimmer": {"fineChannelAliases": ["Dimmer fine"], "defaultValue": "50%",
                   "capability": {"type": "Intensity"}},
        "Strobe": {"capabilities": [
            {"dmxRange": [0, 9], "type": "ShutterStrobe", "shutterEffect": "Closed"},
            {"dmxRange": [10, 255], "type": "ShutterStrobe", "shutterEffect": "Open"}]},
    },
    "templateChannels": {
        "Red $pixelKey": {"capability": {"type": "ColorIntensity", "color": "Red"}},
        "Blue $pixelKey": {"capability": {"type": "ColorIntensity", "color": "Blue"}},
    },
    "modes": [{"name": "full", "channels": [
        "Dimmer", "Dimmer fine", "Strobe", None,
        {"insert": "matrixChannels", "repeatFor": "eachPixelABC", "channelOrder": "perPixel",
         "templateChannels": ["Red $pixelKey", "Blue $pixelKey"]}]}],
}


class ImportTests(unittest.TestCase):
    def test_qlc(self):
        profile = import_profile("spot.qxf", QXF)
        channels = profile["modes"][0]["channels"]
        self.assertEqual([c["type"] for c in channels],
                         ["pan", "pan_fine", "tilt", "strobe", "red", "dimmer"])
        self.assertEqual(channels[3]["default"], 32)
        self.assertEqual(channels[0]["default"], 128)
        self.assertEqual((profile["type"], profile["tiltRange"]), ("movinghead", 200))

    def test_open_fixture_library(self):
        profile = import_profile("bar.json", json.dumps(OFL))
        channels = profile["modes"][0]["channels"]
        self.assertEqual([c["type"] for c in channels],
                         ["dimmer", "dimmer_fine", "strobe", "other", "red", "blue", "red", "blue"])
        self.assertEqual([c.get("head", 0) for c in channels[4:]], [0, 0, 1, 1])
        self.assertEqual(channels[0]["default"], 127)
        self.assertEqual(channels[2]["default"], 10)

    def test_own_format_roundtrip_and_garbage(self):
        own = (ROOT / "fixtures" / "cameo-root-par-6.json").read_text(encoding="utf-8")
        self.assertEqual(len(import_profile("x.json", own)["modes"]), 7)
        for name, content in (("a.json", "{"), ("a.qxf", "<x>"), ("a.qxf", "<x/>"),
                              ("a.json", "[]"), ("a.json", '{"availableChannels": 5, "modes": [1]}')):
            with self.assertRaises(ValueError, msg=content):
                import_profile(name, content)


class OutputTests(unittest.TestCase):
    def test_pro_packet(self):
        packet = output.pro_packet(6, b"\x00" + bytes(512))
        self.assertEqual(packet[:4], bytes((0x7E, 6, 0x01, 0x02)))
        self.assertEqual((len(packet), packet[-1]), (518, 0xE7))

    def test_linux_structures(self):
        self.assertEqual(output.struct.calcsize(output.TERMIOS2), 44)
        expected = 0xC0185500 if output.ctypes.sizeof(output.ctypes.c_void_p) == 8 else 0xC0105500
        self.assertEqual(output.USBDEVFS_CONTROL, expected)

    @unittest.skipUnless(hasattr(os, "openpty"), "braucht ein Pseudoterminal")
    def test_pro_port_probe_and_send_over_pty(self):
        master, slave = os.openpty()
        self.addCleanup(os.close, master)
        self.addCleanup(os.close, slave)
        port = output.ProPort(os.ttyname(slave))
        self.addCleanup(port.close)
        received = bytearray()

        def widget():
            while len(received) < 7 + 518:
                received.extend(os.read(master, 1024))
                if len(received) == 7:
                    os.write(master, output.pro_packet(3, bytes(5)))

        thread = threading.Thread(target=widget, daemon=True)
        thread.start()
        self.assertTrue(port.probe(2))
        port.send(bytes([9]) * 512)
        thread.join(2)
        self.assertEqual(bytes(received[7:]), output.pro_packet(6, b"\x00" + bytes([9]) * 512))

    def test_find_udmx(self):
        with tempfile.TemporaryDirectory() as root:
            device = Path(root) / "1-1"
            device.mkdir()
            for name, value in (("idVendor", "16c0"), ("idProduct", "05dc"),
                                ("busnum", "1"), ("devnum", "4")):
                (device / name).write_text(value + "\n")
            self.assertEqual(output.find_udmx(root), "/dev/bus/usb/001/004")


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.app = App(self.tmp.name, "sim")
        self.server = make_server(self.app, "127.0.0.1", 0)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.app.start()
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]
        self.addCleanup(self.app.shutdown)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def post(self, action, payload, content_type="application/json"):
        request = urllib.request.Request(
            self.base + "/api/" + action, json.dumps(payload).encode(),
            {"Content-Type": content_type})
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, json.load(response)
        except HTTPError as e:
            return e.code, json.load(e)

    def get(self, path):
        with urllib.request.urlopen(self.base + path) as response:
            return response.read()

    def test_pages_and_state(self):
        for path in ("/", "/app.js", "/style.css", "/stage3d.js"):
            self.assertTrue(self.get(path))
        show = json.loads(self.get("/api/show"))
        self.assertEqual(len(show["devices"]), 15)
        self.assertEqual(len(show["devices"][0]["channels"]), 9)
        self.assertEqual(json.loads(self.get("/api/live"))["output"]["driver"] in ("sim", ""), True)
        self.assertIn(b"ROOT PAR 6", self.get("/api/profile?id=cameo-root-par-6"))
        for path in ("/../run.py", "/dmx/server.py", "/api/nix"):
            with self.assertRaises(HTTPError):
                self.get(path)

    def test_stage_save(self):
        place = {"x": 1.5, "z": -2, "y": 3, "yaw": 180, "tilt": 30, "hang": True, "beam": 20}
        status, _ = self.post("stage.save", {"stage": {"room": {"width": 12, "depth": 9, "height": 5},
                                                       "places": {PAR: place, "weg": place}}})
        self.assertEqual(status, 200)
        stage = json.loads(self.get("/api/show"))["stage"]
        self.assertEqual(stage["room"], {"width": 12, "depth": 9, "height": 5})
        self.assertEqual(stage["places"], {PAR: place})
        # Bleibt nach einem Neustart erhalten
        self.assertEqual(Store(self.tmp.name, self.app.library).show["stage"]["places"], {PAR: place})

    def test_actions(self):
        self.assertEqual(self.post("color", {"devices": [PAR], "color": {"r": 255}})[0], 200)
        status, scene = self.post("scene.save", {"name": "Neu", "fade": 0, "devices": [PAR]})
        self.assertEqual(status, 200)
        self.assertEqual(self.post("scene.save", {"id": scene["id"], "name": "Umbenannt"})[0], 200)
        self.assertEqual(len(self.app.store.find("scenes", scene["id"])["values"]), 1)
        status, program = self.post("program.save", {"program": {
            "name": "P", "kind": "chase", "steps": [{"scene": scene["id"], "hold": 1, "fade": 0}]}})
        self.assertEqual(status, 200)
        self.assertEqual(self.post("program.start", {"id": program["id"]})[0], 200)
        self.assertIn(program["id"], json.loads(self.get("/api/live"))["running"])
        self.assertEqual(self.post("scene.delete", {"id": scene["id"]})[0], 200)
        self.assertEqual(self.post("program.delete", {"id": program["id"]})[0], 200)
        self.assertEqual(self.post("alloff", {})[0], 200)

    def test_colorfx_and_new_rig(self):
        steps = [{"color": {"r": 255}, "hold": 0.5, "fade": 0}, {"color": {}, "hold": 0.5, "fade": 0}]
        status, saved = self.post("colorfx.save", {"colorfx": {"name": "Blinker", "steps": steps}})
        self.assertEqual(status, 200)
        show = json.loads(self.get("/api/show"))
        self.assertIn("Blinker", [e["name"] for e in show["colorfx"]])
        fx = {"effect": "steps", "steps": steps, "custom": saved["id"], "label": "Blinker"}
        self.assertEqual(self.post("fx", {"key": "par", "slot": "color", "devices": [PAR],
                                          "program": fx})[0], 200)
        status, scene = self.post("scene.save", {"name": "Blink", "devices": [PAR]})
        entry = next(s for s in json.loads(self.get("/api/show"))["scenes"] if s["id"] == scene["id"])
        self.assertEqual(entry["fx"][0]["label"], "Blinker")
        self.assertEqual(self.post("colorfx.delete", {"id": saved["id"]})[0], 200)
        self.assertNotIn(saved["id"], [e["id"] for e in json.loads(self.get("/api/show"))["colorfx"]])
        self.assertEqual(self.post("colorfx.save", {"colorfx": {"name": "Leer", "steps": []}})[0], 400)

        rig = [{"profile": "cameo-root-par-6", "mode": "9 Kanal", "count": 4}]
        status, result = self.post("rig.new", {"devices": rig, "tidy": True})
        self.assertEqual(status, 200)
        self.assertEqual(result["devices"], 4)
        show = json.loads(self.get("/api/show"))
        self.assertEqual([d["address"] for d in show["devices"]], [1, 11, 21, 31])
        self.assertEqual(len(json.loads(self.get("/api/live"))["runs"]), 0)
        self.assertTrue((Path(self.tmp.name) / result["backup"]).exists())
        self.assertEqual(self.post("rig.new", {"devices": []})[0], 400)
        self.assertEqual(len(json.loads(self.get("/api/show"))["devices"]), 4)  # unverändert

    def test_devices_and_profiles(self):
        new = {"profile": "cameo-root-par-6", "mode": "9 Kanal", "name": "Zusatz", "address": 400}
        self.assertEqual(self.post("device.save", {"device": new, "count": 3})[0], 200)
        names = [d["name"] for d in self.app.store.show["devices"][-3:]]
        self.assertEqual(names, ["Zusatz 1", "Zusatz 2", "Zusatz 3"])
        self.assertEqual(self.post("device.save", {"device": dict(new, address=510)})[0], 400)
        self.assertEqual(self.post("device.save", {"device": dict(new, address=495), "count": 3})[0], 400)
        self.assertEqual(len(self.app.store.show["devices"]), 18)  # nichts halb angelegt
        status, result = self.post("profile.import", {"filename": "s.qxf", "content": QXF})
        self.assertEqual((status, result["modes"]), (200, 1))
        used = dict(new, profile=result["id"], mode="6ch", address=480)
        self.assertEqual(self.post("device.save", {"device": used})[0], 200)
        self.assertEqual(self.post("profile.delete", {"id": result["id"]})[0], 400)
        # Neue Geräte landen auf Wunsch in einer neuen oder vorhandenen Gruppe
        extra = dict(new, name="Extra", address=440)
        self.assertEqual(self.post("device.save", {"device": extra, "group": "new"})[0], 200)
        group = self.app.store.show["groups"][-1]
        self.assertEqual((group["name"], group["devices"]), ("PARs", [self.app.store.show["devices"][-1]["id"]]))
        self.post("device.save", {"device": dict(extra, address=450), "group": "par"})
        self.assertIn(self.app.store.show["devices"][-1]["id"], self.app.store.find("groups", "par")["devices"])

    def test_group_effects_and_hold_buttons(self):
        show = json.loads(self.get("/api/show"))
        self.assertEqual([g["name"] for g in show["groups"]], ["PARs", "LED-Bars", "Moving Heads"])
        fx = {"effect": "colorfade", "period": 10, "spread": 0.5, "colors": [{"r": 255}, {"b": 255}]}
        pars = {"key": "par", "slot": "color", "devices": [PAR, "par2"]}
        self.assertEqual(self.post("fx", dict(pars, program=fx))[0], 200)
        runs = json.loads(self.get("/api/live"))["runs"]
        self.assertEqual([(r["id"], r["slot"], r["devices"], r["program"]["effect"]) for r in runs],
                         [("fx:par:color", "color", [PAR, "par2"], "colorfade")])
        status, scene = self.post("scene.save", {"name": "Bunt", "devices": [PAR, "par2"]})
        entry = next(s for s in json.loads(self.get("/api/show"))["scenes"] if s["id"] == scene["id"])
        self.assertEqual(entry["fx"][0]["colors"], ["#ff0000", "#0000ff"])
        self.assertEqual(self.post("fx", dict(pars, program=None))[0], 200)
        self.assertEqual(json.loads(self.get("/api/live"))["runs"], [])
        points = {"shape": "points", "period": 8,
                  "waypoints": [{MH: {"pan": 0, "tilt": 0}}, {MH: {"pan": 1, "tilt": 1}}]}
        self.post("fx", {"key": "movinghead", "slot": "move", "devices": [MH], "program": points})
        self.assertEqual(len(json.loads(self.get("/api/show"))["waypoints"]["movinghead"]), 2)
        self.assertEqual(self.post("fx", dict(pars, slot="chase", program=fx))[0], 400)

        self.assertEqual(self.post("flash", {"kind": "strobe", "on": True})[0], 200)
        self.assertEqual(json.loads(self.get("/api/live"))["flash"], ["strobe"])
        self.post("flash", {"kind": "strobe", "on": False})
        self.assertEqual(self.post("flash", {"kind": "boom", "on": True})[0], 400)
        self.assertEqual(self.post("identify", {"id": PAR})[0], 200)
        self.assertEqual(self.post("identify", {"id": "fehlt"})[0], 400)

        status, group = self.post("group.save", {"group": {"name": "Bühne", "devices": [PAR, BAR, "x"]}})
        self.assertEqual(self.app.store.find("groups", group["id"])["devices"], [PAR, BAR])
        self.assertEqual(self.post("group.save", {"group": {"name": "Leer", "devices": []}})[0], 400)
        self.assertEqual(self.post("group.delete", {"id": group["id"]})[0], 200)

    def test_rejects_bad_requests(self):
        self.assertEqual(self.post("alloff", {}, "text/plain")[0], 415)
        self.assertEqual(self.post("nix", {})[0], 404)
        self.assertEqual(self.post("color", {"devices": [PAR]})[0], 400)
        self.assertEqual(self.post("scene.recall", {"id": "fehlt"})[0], 400)
        self.assertEqual(self.post("settings.save", {"settings": {"devicePath": "/etc/passwd"}})[0], 400)


if __name__ == "__main__":
    unittest.main()
