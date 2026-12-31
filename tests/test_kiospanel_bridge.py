import importlib.util
import os
import unittest
from pathlib import Path

os.environ.setdefault("VOXELLIVE_BRIDGE_TOKEN", "test-token-that-is-long-enough-123456")
BRIDGE_PATH = Path(__file__).resolve().parents[1] / "kiospanel-bridge" / "app.py"
SPEC = importlib.util.spec_from_file_location("voxellive_kiospanel_bridge_test_module", BRIDGE_PATH)
bridge = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(bridge)


class KiosPanelBridgeValidationTests(unittest.TestCase):
    def test_normalise_snapshot_keeps_only_allowed_read_only_fields(self):
        value = bridge._normalise_snapshot({
            "device_id": "android-device-01",
            "device_name": "VoxelLive Device",
            "minecraft_connected": True,
            "active_preset": "TNT Challenge",
            "preset_count": 4,
            "gift_count": 12,
            "active_gift_count": 8,
            "overlay_rule_count": 6,
            "tiktok_username": "must-not-be-kept",
            "chat": "must-not-be-kept",
        })
        self.assertTrue(value["minecraft_connected"])
        self.assertEqual(value["active_preset"], "TNT Challenge")
        self.assertEqual(value["gift_count"], 12)
        self.assertNotIn("tiktok_username", value)
        self.assertNotIn("chat", value)

    def test_counts_are_clamped(self):
        value = bridge._normalise_snapshot({
            "device_id": "desktop-01",
            "preset_count": -9,
            "gift_count": 999999999,
            "active_gift_count": "not-a-number",
            "overlay_rule_count": 4,
        })
        self.assertEqual(value["preset_count"], 0)
        self.assertEqual(value["gift_count"], 100000)
        self.assertEqual(value["active_gift_count"], 0)

    def test_invalid_device_id_is_rejected(self):
        with self.assertRaises(ValueError):
            bridge._normalise_snapshot({"device_id": "../other-folder"})

    def test_device_name_is_sanitised(self):
        value = bridge._normalise_snapshot({
            "device_id": "desktop-02",
            "device_name": "  VoxelLive\n  Device  ",
        })
        self.assertEqual(value["device_name"], "VoxelLive Device")


if __name__ == "__main__":
    unittest.main()
