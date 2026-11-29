import importlib.util
from pathlib import Path
import sys
import unittest

TOOLS = Path(__file__).resolve().parents[1] / "tools"
sys.path.insert(0, str(TOOLS))
spec = importlib.util.spec_from_file_location("tank_report_protection", TOOLS / "tank-report.py")
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)


def frame(tick, guard=0):
    return {"source_tick": tick, "state": {"tanks": [{"seat": 0, "effects": {"spawn_guard": guard}}]}}


def hit(tick, seat=0):
    return {"frame": tick, "event": {"type": "hit", "target": seat, "damage": 1}}


class ProtectionTests(unittest.TestCase):
    def test_real_214_style_block_uses_pre_damage_guard(self):
        replay = {"streams": {"public_frames": [frame(213, 6), frame(214, 5)],
                               "public_events": [hit(214), {"frame": 214, "event": {
                                   "type": "shield_block", "target": 0, "absorbed": 1}}]}}
        self.assertEqual(report.spawn_guard_ticks(replay, 0), {214})

    def test_last_guard_tick_and_respawn_tick_are_both_protected(self):
        replay = {"streams": {"public_frames": [frame(199), frame(200, 19), frame(218, 1), frame(219), frame(220)],
                               "public_events": [{"frame": 200, "event": {"type": "respawn", "seat": 0}},
                                                 hit(200), hit(219), hit(220)]}}
        self.assertEqual(report.spawn_guard_ticks(replay, 0), {200, 219})

    def test_another_seat_is_not_counted(self):
        replay = {"streams": {"public_frames": [frame(213, 6), frame(214, 5)],
                               "public_events": [hit(214, 1)]}}
        self.assertEqual(report.spawn_guard_ticks(replay, 0), set())


if __name__ == "__main__":
    unittest.main()
