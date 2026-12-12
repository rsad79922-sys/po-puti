#!/usr/bin/env python3
"""Sample public HTTPS endpoints and keep an anonymized SQLite history."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


RETENTION_DAYS = 35
ALERT_AFTER = 3
DEFAULT_TARGETS = Path(__file__).with_name("targets.json")
TAG = re.compile(r"[a-z0-9][a-z0-9_-]{0,62}\Z")
TIMINGS = {
    "dns_ms": "time_namelookup",
    "tcp_ms": "time_connect",
    "tls_ms": "time_appconnect",
    "ttfb_ms": "time_starttransfer",
    "total_ms": "time_total",
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS samples (
    vantage TEXT NOT NULL, target TEXT NOT NULL, checked_ms INTEGER NOT NULL,
    outcome TEXT NOT NULL, http_status INTEGER, proxy_status INTEGER, curl_exit INTEGER,
    dns_ms INTEGER, tcp_ms INTEGER, tls_ms INTEGER, ttfb_ms INTEGER, total_ms INTEGER,
    PRIMARY KEY (vantage, target, checked_ms)
);
CREATE INDEX IF NOT EXISTS sample_retention ON samples (checked_ms);

CREATE TABLE IF NOT EXISTS incidents (
    vantage TEXT NOT NULL, target TEXT NOT NULL, first_failed_ms INTEGER NOT NULL,
    last_failed_ms INTEGER NOT NULL, failed_samples INTEGER NOT NULL,
    previous_ok_ms INTEGER, first_ok_ms INTEGER, closed_reason TEXT,
    notified INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (vantage, target, first_failed_ms)
);
CREATE UNIQUE INDEX IF NOT EXISTS open_incident
    ON incidents (vantage, target) WHERE closed_reason IS NULL;
"""


def utc(ms):
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec="milliseconds")


def now_ms():
    return time.time_ns() // 1_000_000


def load_targets(path):
    targets = json.loads(path.read_text(encoding="utf-8"))
    labels = set()
    if not isinstance(targets, list) or not targets:
        raise ValueError("targets must be a non-empty list")
    for item in targets:
        if not isinstance(item, dict) or not all(isinstance(item.get(key), str) for key in ("name", "url", "expect")):
            raise ValueError("each target needs a name, URL and response check")
        label, address, expect = item["name"], urlsplit(item["url"]), item["expect"]
        marker = item.get("contains", "")
        if not isinstance(marker, str) or (marker and expect != "html"):
            raise ValueError("contains is an optional UTF-8 string for HTML responses")
        if not TAG.fullmatch(label) or label in labels:
            raise ValueError("invalid or duplicate target label")
        if (address.scheme != "https" or not address.hostname or address.username is not None
                or address.password is not None or address.query or address.fragment):
            raise ValueError("probes need public HTTPS URLs without credentials, queries or fragments")
        if expect not in {"html", "json", "health", "sqlite-health"}:
            raise ValueError("unknown response check")
        labels.add(label)
    return targets


def classify(exit_code, meta, body, expect, marker=b''):
    if exit_code:
        if exit_code == 28:
            if meta.get("time_starttransfer"):
                return "body_timeout"
            if meta.get("time_appconnect"):
                return "response_timeout"
            if meta.get("time_connect"):
                return "tls_or_proxy_timeout"
            return "connection_timeout"
        return {
            5: "proxy_dns_error", 6: "dns_error", 7: "connect_error", 35: "tls_error",
            51: "certificate_error", 60: "certificate_error", 63: "response_too_large",
            77: "monitor_error", 1: "monitor_error", 2: "monitor_error",
            3: "monitor_error", 4: "monitor_error", 48: "monitor_error",
        }.get(exit_code, "transport_error")

    if meta.get("http_code") != 200:
        return "http_error"

    mime = (meta.get("content_type") or "").split(";", 1)[0].strip().lower()
    if expect == "html":
        if mime == "text/html" and b"<html" in body[:4096].lower() and marker in body:
            return "ok"
        return "unexpected_body"

    if mime != "application/json":
        return "unexpected_body"
    try:
        data = json.loads(body)
    except (ValueError, UnicodeError):
        return "unexpected_body"
    if not isinstance(data, dict):
        return "unexpected_body"
    if expect != "json" and data.get("ok") is not True:
        return "unhealthy"
    if expect == "sqlite-health" and data.get("backend") != "sqlite":
        return "unhealthy"
    return "ok"


def measure(target, vantage):
    start = now_ms()
    command = [
        "curl", "-q", "--silent", "--show-error", "--globoff", "--proto", "=https",
        "--connect-timeout", "6", "--max-time", "12", "--max-filesize", "262144",
        "--header", "Cache-Control: no-cache",
        "--write-out", "\n%{json}", "--url", target["url"],
    ]
    meta, exit_code, outcome = {}, None, "monitor_error"
    try:
        result = subprocess.run(command, capture_output=True, timeout=16, check=False)
        exit_code = result.returncode
        body, _, encoded = result.stdout.rpartition(b"\n")
        meta = json.loads(encoded)
        outcome = classify(exit_code, meta, body, target["expect"], target.get("contains", "").encode("utf-8"))
    except (OSError, ValueError, UnicodeError, subprocess.TimeoutExpired):
        pass
    return {
        "vantage": vantage, "target": target["name"], "checked_ms": start, "outcome": outcome,
        "http_status": meta.get("http_code") or None, "proxy_status": meta.get("http_connect") or None,
        "curl_exit": exit_code,
        **{name: round(meta[key] * 1000) if key in meta else None for name, key in TIMINGS.items()},
    }


def record(db, row, interval):
    db.execute("""
        INSERT INTO samples VALUES (
            :vantage, :target, :checked_ms, :outcome, :http_status, :proxy_status, :curl_exit,
            :dns_ms, :tcp_ms, :tls_ms, :ttfb_ms, :total_ms
        )
    """, row)
    vantage, target, checked = row["vantage"], row["target"], row["checked_ms"]
    latest = db.execute("""
        SELECT * FROM incidents WHERE vantage = ? AND target = ? AND closed_reason IS NULL
    """, (vantage, target)).fetchone()
    if latest and (checked - latest["last_failed_ms"] > interval * 1500
                   or row["outcome"] == "monitor_error"):
        db.execute("""
            UPDATE incidents SET closed_reason = 'measurement_gap'
            WHERE vantage = ? AND target = ? AND closed_reason IS NULL
        """, (vantage, target))
        latest = None

    if row["outcome"] == "monitor_error":
        return
    if row["outcome"] == "ok":
        if latest:
            db.execute("""
                UPDATE incidents SET first_ok_ms = ?, closed_reason = 'recovered'
                WHERE vantage = ? AND target = ? AND closed_reason IS NULL
            """, (checked, vantage, target))
        return

    if latest:
        db.execute("""
            UPDATE incidents SET last_failed_ms = ?, failed_samples = failed_samples + 1
            WHERE vantage = ? AND target = ? AND closed_reason IS NULL
        """, (checked, vantage, target))
        return

    previous = db.execute("""
        SELECT MAX(checked_ms) FROM samples WHERE vantage = ? AND target = ? AND outcome = 'ok'
    """, (vantage, target)).fetchone()[0]
    db.execute("""
        INSERT INTO incidents (vantage, target, first_failed_ms, last_failed_ms, failed_samples, previous_ok_ms)
        VALUES (?, ?, ?, ?, 1, ?)
    """, (vantage, target, checked, checked, previous))


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def notify(db, sample, webhook):
    if not webhook or sample["outcome"] in {"ok", "monitor_error"}:
        return
    incident = db.execute("""
        SELECT * FROM incidents WHERE vantage = ? AND target = ? AND closed_reason IS NULL
            AND failed_samples >= ? AND notified = 0
    """, (sample["vantage"], sample["target"], ALERT_AFTER)).fetchone()
    if incident is None:
        return

    first = incident["first_failed_ms"]
    event_id = f"{sample['vantage']}/{sample['target']}/{first}"
    event = {
        "text": f"{sample['target']} недоступен из {sample['vantage']} с {utc(first)}",
        "event_id": event_id,
        "outcome": sample["outcome"],
        "http_status": sample["http_status"],
    }
    request = Request(webhook, data=json.dumps(event).encode(),
                      headers={"Content-Type": "application/json", "Idempotency-Key": event_id})
    try:
        with build_opener(RejectRedirects()).open(request, timeout=6) as response:
            if not 200 <= response.status < 300:
                raise URLError("webhook rejected the request")
    except (OSError, URLError, ValueError):
        print(f"webhook delivery failed for {sample['target']}", file=sys.stderr, flush=True)
        return
    with db:
        db.execute("""
            UPDATE incidents SET notified = 1 WHERE vantage = ? AND target = ? AND first_failed_ms = ?
        """, (sample["vantage"], sample["target"], first))


def sample_loop(db, args, targets, webhook):
    next_sample = time.monotonic()
    cutoff_ms = RETENTION_DAYS * 86_400_000
    with ThreadPoolExecutor(max_workers=min(len(targets), 8)) as pool:
        rounds = 0
        while args.count is None or rounds < args.count:
            rows = list(pool.map(lambda target: measure(target, args.vantage), targets))
            now = now_ms()
            with db:
                for row in rows:
                    record(db, row, args.interval)
                db.execute("DELETE FROM samples WHERE checked_ms < ?", (now - cutoff_ms,))
                db.execute("""
                    DELETE FROM incidents WHERE closed_reason IS NOT NULL
                        AND COALESCE(first_ok_ms, last_failed_ms) < ?
                """, (now - cutoff_ms,))
            for row in rows:
                print(json.dumps({**row, "checked_utc": utc(row["checked_ms"])}), flush=True)
                notify(db, row, webhook)

            rounds += 1
            if rounds == args.count:
                break
            next_sample += args.interval
            delay = next_sample - time.monotonic()
            if delay < 0:
                next_sample = time.monotonic() + args.interval
                delay = args.interval
            time.sleep(delay)


def run(args):
    targets = load_targets(args.targets)
    webhook = os.environ.get("POPUTI_MONITOR_WEBHOOK_URL")
    if webhook:
        address = urlsplit(webhook)
        if address.scheme != "https" or not address.hostname or address.username is not None or address.fragment:
            raise ValueError("webhook must use HTTPS and cannot embed HTTP auth")
    args.db.parent.mkdir(parents=True, exist_ok=True)
    with args.db.with_suffix(args.db.suffix + ".lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("the monitor is already running for this database") from None
        with closing(sqlite3.connect(args.db, timeout=10)) as db:
            db.row_factory = sqlite3.Row
            db.executescript(SCHEMA)
            sample_loop(db, args, targets, webhook)


def export(args):
    with closing(sqlite3.connect(args.db.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        if args.samples:
            for row in db.execute("SELECT * FROM samples ORDER BY checked_ms, vantage, target"):
                print(json.dumps({**dict(row), "checked_utc": utc(row["checked_ms"])}))
            return
        for row in db.execute("SELECT * FROM incidents ORDER BY first_failed_ms"):
            times = {key.replace("_ms", "_utc"): utc(row[key]) if row[key] is not None else None
                     for key in ("first_failed_ms", "last_failed_ms", "previous_ok_ms", "first_ok_ms")}
            first, last, before, after = (
                row["first_failed_ms"], row["last_failed_ms"], row["previous_ok_ms"], row["first_ok_ms"]
            )
            print(json.dumps({
                "vantage": row["vantage"], "target": row["target"],
                "failed_samples": row["failed_samples"], **times,
                "failed_sample_span_seconds": (last - first) / 1000,
                "time_to_first_ok_sample_seconds": (after - first) / 1000 if after is not None else None,
                "between_ok_samples_seconds": (after - before) / 1000
                if after is not None and before is not None else None,
                "closed_reason": row["closed_reason"], "notified": bool(row["notified"]),
            }))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    worker = modes.add_parser("run")
    worker.add_argument("--db", type=Path, required=True)
    worker.add_argument("--targets", type=Path, default=DEFAULT_TARGETS)
    worker.add_argument("--vantage", required=True)
    worker.add_argument("--interval", type=int, default=45, choices=range(30, 61), metavar="30–60")
    worker.add_argument("--count", type=int, help="sample this many rounds, then exit")
    output = modes.add_parser("export")
    output.add_argument("--db", type=Path, required=True)
    output.add_argument("--samples", action="store_true", help="export individual probes instead of incidents")
    args = parser.parse_args()
    os.umask(0o077)
    if args.mode == "export":
        export(args)
    else:
        if not TAG.fullmatch(args.vantage) or (args.count is not None and args.count < 1):
            parser.error("invalid vantage label or count")
        run(args)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, sqlite3.Error) as error:
        print(f"monitor could not run ({type(error).__name__})", file=sys.stderr)
        sys.exit(1)
