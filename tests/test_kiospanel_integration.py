from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class KiosPanelIntegrationTests(unittest.TestCase):
    def test_dashboard_loads_kiospanel_before_app(self):
        html = (ROOT / "app/src/main/assets/dashboard-override/web/index.html").read_text(encoding="utf-8")
        self.assertIn('<script src="/kiospanel.js"></script>', html)
        self.assertLess(html.index('/kiospanel.js'), html.index('/app.js'))
        self.assertIn('id="kiospanel-pill"', html)
        self.assertIn('id="kiospanel-summary"', html)

    def test_kiospanel_reads_existing_voxellive_apis(self):
        script = (ROOT / "app/src/main/assets/dashboard-override/web/kiospanel.js").read_text(encoding="utf-8")
        for endpoint in (
            "/api/status",
            "/api/config",
            "/api/gifts",
            "/api/gift-overlay/rules",
        ):
            self.assertIn(endpoint, script)
        self.assertIn("getActivityLog", script)
        self.assertIn("deviceId", script)

    def test_android_and_windows_package_kiospanel_asset(self):
        kotlin = (ROOT / "app/src/main/java/com/voxellive/independent/RuntimePayload.kt").read_text(encoding="utf-8")
        desktop = (ROOT / "windows/desktop_app.py").read_text(encoding="utf-8")
        self.assertIn('"web/kiospanel.js"', kotlin)
        self.assertIn('"kiospanel.js"', kotlin)
        self.assertIn('"kiospanel.js"', desktop)

    def test_dashboard_starts_and_stops_kiospanel_with_session(self):
        script = (ROOT / "app/src/main/assets/dashboard-override/web/app.js").read_text(encoding="utf-8")
        self.assertIn("window.KiosPanel.start()", script)
        self.assertIn("window.KiosPanel.stop()", script)
        self.assertIn("kiospanel:update", script)


if __name__ == "__main__":
    unittest.main()
