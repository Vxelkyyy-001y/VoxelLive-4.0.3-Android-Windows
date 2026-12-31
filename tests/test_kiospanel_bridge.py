import importlib.util
import os
import json
import tempfile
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



 
class KiosPanelPairingTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        root = Path(self.temp_dir.name)
        bridge.DATA_DIR = root
        bridge.DATA_FILE = root / "devices.json"
        bridge.DEVICE_AUTH_FILE = root / "device_auth.json"
        bridge.PAIR_REQUESTS_FILE = root / "pair_requests.json"

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_pair_request_approval_and_one_time_device_token(self):
        device_id = "android-device-pair-01"
        proof = "device-proof-" + ("a" * 48)
        request = bridge._request_pairing({
            "device_id": device_id,
            "device_name": "VoxelLive Friend Device",
            "app_version": "4.0.3",
            "pair_secret": proof,
        })
        self.assertEqual(len(request["code"]), 8)

        approval = bridge._approve_pairing({"code": request["code"]})
        self.assertTrue(approval["ok"])
        self.assertEqual(approval["device_id"], device_id)

        completed = bridge._complete_pairing({"code": request["code"], "pair_secret": proof})
        self.assertEqual(completed["status"], "approved")
        device_token = completed["device_token"]
        self.assertTrue(bridge._device_authorised(device_id, device_token))
        self.assertFalse(bridge._device_authorised(device_id, bridge.TOKEN))

        repeated = bridge._complete_pairing({"code": request["code"], "pair_secret": proof})
        self.assertEqual(repeated["status"], "complete")
        self.assertNotIn("device_token", repeated)

        auth_store = json.loads(bridge.DEVICE_AUTH_FILE.read_text(encoding="utf-8"))
        self.assertNotEqual(auth_store[device_id]["token_hash"], device_token)

    def test_pairing_requires_the_original_device_proof(self):
        request = bridge._request_pairing({
            "device_id": "android-device-pair-02",
            "pair_secret": "b" * 64,
        })
        bridge._approve_pairing({"code": request["code"]})
        with self.assertRaises(ValueError):
            bridge._complete_pairing({"code": request["code"], "pair_secret": "c" * 64})

    def test_device_token_is_bound_to_its_device_id(self):
        request = bridge._request_pairing({
            "device_id": "android-device-pair-03",
            "pair_secret": "d" * 64,
        })
        bridge._approve_pairing({"code": request["code"]})
        token = bridge._complete_pairing({
            "code": request["code"],
            "pair_secret": "d" * 64,
        })["device_token"]
        self.assertTrue(bridge._device_authorised("android-device-pair-03", token))
        self.assertFalse(bridge._device_authorised("different-device-04", token))


if __name__ == "__main__":
    unittest.main()
