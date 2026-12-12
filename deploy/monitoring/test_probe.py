from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import probe


class ProbeTest(unittest.TestCase):
    def test_requires_expected_response(self):
        meta = {"http_code": 200, "content_type": "application/json; charset=utf-8"}
        self.assertEqual(probe.classify(0, meta, b'{"ok":true,"backend":"sqlite"}', "sqlite-health"), "ok")
        self.assertEqual(probe.classify(0, meta, b'{"ok":false,"backend":"sqlite"}', "sqlite-health"), "unhealthy")
        self.assertEqual(probe.classify(0, meta, b'{"ok":true}', "sqlite-health"), "unhealthy")
        self.assertEqual(probe.classify(0, meta, b"not-json", "sqlite-health"), "unexpected_body")
        html_meta = {**meta, "content_type": "text/html"}
        marker = b'<div id="app"'
        self.assertEqual(probe.classify(0, html_meta, b"<html>proxy page</html>", "html", marker),
                         "unexpected_body")
        self.assertEqual(probe.classify(0, html_meta, b'<html><div id="app"></div></html>', "html", marker), "ok")

    def test_distinguishes_http_and_transport(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.row_factory = sqlite3.Row
            db.executescript(probe.SCHEMA)
            for i, status in enumerate((500, 502, 503, 504)):
                outcome = probe.classify(0, {"http_code": status}, b"", "sqlite-health")
                self.assertEqual(outcome, "http_error")
                probe.record(db, self.sample(i * 45_000, outcome, status), 45)
            self.assertEqual([r[0] for r in db.execute("SELECT http_status FROM samples ORDER BY checked_ms")],
                             [500, 502, 503, 504])
        self.assertEqual(probe.classify(28, {}, b"", "html"), "connection_timeout")
        self.assertEqual(probe.classify(28, {"time_connect": 0.1}, b"", "html"), "tls_or_proxy_timeout")
        self.assertEqual(probe.classify(28, {"time_appconnect": 0.2}, b"", "html"), "response_timeout")
        self.assertEqual(probe.classify(60, {}, b"", "html"), "certificate_error")

    def test_failure_notification_and_recovery(self):
        with closing(sqlite3.connect(":memory:")) as db, patch("probe.build_opener") as opener:
            db.row_factory = sqlite3.Row
            db.executescript(probe.SCHEMA)
            response = opener.return_value.open.return_value.__enter__.return_value
            response.status = 204
            for i, outcome in enumerate(("ok", "http_error", "http_error", "http_error", "http_error", "ok")):
                sample = self.sample(i * 45_000, outcome)
                with db:
                    probe.record(db, sample, 45)
                probe.notify(db, sample, "https://example.test/receiver")
                self.assertEqual(opener.return_value.open.call_count, int(i >= 3))
            incident = db.execute("SELECT * FROM incidents").fetchone()
            self.assertEqual(incident["failed_samples"], 4)
            self.assertEqual(incident["first_failed_ms"], 45_000)
            self.assertEqual(incident["last_failed_ms"], 180_000)
            self.assertEqual(incident["first_ok_ms"], 225_000)
            self.assertEqual(incident["closed_reason"], "recovered")

    def test_gap_and_monitor_error_do_not_extend_an_incident(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.row_factory = sqlite3.Row
            db.executescript(probe.SCHEMA)
            for stamp, outcome in [(0, "http_error"), (90_000, "http_error"), (135_000, "monitor_error")]:
                probe.record(db, self.sample(stamp, outcome), 45)
            rows = db.execute("SELECT * FROM incidents ORDER BY first_failed_ms").fetchall()
            self.assertEqual([r["closed_reason"] for r in rows], ["measurement_gap", "measurement_gap"])
            self.assertEqual([r["failed_samples"] for r in rows], [1, 1])

    def test_curl_body_and_metadata_are_not_returned(self):
        body = b'{"ok":true,"backend":"sqlite","ignored":"example-private-value"}'
        meta = json.dumps({
            "http_code": 200, "http_connect": 200, "content_type": "application/json",
            "time_starttransfer": 0.125, "time_total": 0.136,
        }).encode()
        with patch("probe.subprocess.run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = body + b"\n" + meta
            row = probe.measure({"name": "api", "url": "https://example.test/health",
                                 "expect": "sqlite-health"}, "remote")
        self.assertEqual(row["ttfb_ms"], 125)
        self.assertEqual(row["total_ms"], 136)
        self.assertEqual(row["proxy_status"], 200)
        self.assertEqual(row["outcome"], "ok")
        self.assertNotIn("example-private-value", json.dumps(row))

    def test_export_is_read_only(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = Path(temp_dir, "checks.sqlite")
            with closing(sqlite3.connect(db_path)) as db:
                db.row_factory = sqlite3.Row
                db.executescript(probe.SCHEMA)
                for stamp, outcome in enumerate(("ok", "http_error", "ok")):
                    probe.record(db, self.sample(stamp * 45_000, outcome), 45)
                db.commit()
            original = db_path.read_bytes()
            export = subprocess.run([sys.executable, "-B", probe.__file__, "export", "--db", str(db_path)],
                                    capture_output=True, check=True, text=True)
            data = json.loads(export.stdout)
            self.assertEqual(data["failed_sample_span_seconds"], 0)
            self.assertEqual(data["time_to_first_ok_sample_seconds"], 45)
            self.assertEqual(data["between_ok_samples_seconds"], 90)
            self.assertEqual(original, db_path.read_bytes())

    @staticmethod
    def sample(stamp, outcome, http_status=None):
        return {
            "vantage": "test", "target": "api", "checked_ms": stamp, "outcome": outcome,
            "http_status": http_status, "proxy_status": None, "curl_exit": None,
            **dict.fromkeys(probe.TIMINGS),
        }


if __name__ == "__main__":
    unittest.main()
