#!/usr/bin/env python3
"""Read existing service logs and return minute-level aggregate evidence."""
import argparse
from collections import Counter
from datetime import datetime, timedelta, timezone
import gzip
import json
from pathlib import Path
import re
import shutil
import subprocess

from resources import snapshot


NGINX = Path("/var/log/nginx")
UNITS = ("po-puti.service", "po-puti-health.service", "nginx.service")
ACCESS_LOG = re.compile(
    r"^(\S+) [A-Z]+ (\S+) ([1-5]\d\d) \d+ (\d+(?:\.\d+)?) (\S+)"
)
NGINX_ERRORS = {
    "upstream_timeout": "upstream timed out",
    "upstream_connect_error": "connect() failed",
    "tls_handshake_error": "ssl_do_handshake() failed",
}
JOURNAL_EVENTS = {
    "scheduled_restart": "scheduled restart job",
    "main_process_exit": "main process exited",
    "backend_started": "по пути api running at",
    "oom": "oom-kill",
    "health_failed": "health_failed",
    "slow_api": "[api-slow]",
    "aborted_api": "[api-aborted]",
    "sqlite_busy": "sqlite_busy",
    "sqlite_locked": "sqlite_locked",
    "disk_io_error": "i/o error",
}


def parse_utc(value):
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise ValueError("the time must include a UTC offset")
    return stamp.astimezone(timezone.utc)


def minute(stamp):
    return stamp.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def nginx_summary(since, until, kind, log_dir=NGINX):
    files = sorted(log_dir.glob(f"po-puti-{kind}.log*"))
    readable, failed, parsed = 0, 0, 0
    counts, longest = Counter(), {}
    for file in files:
        opener = gzip.open if file.suffix == ".gz" else open
        try:
            with opener(file, "rt", encoding="utf-8", errors="replace") as stream:
                readable += 1
                for line in stream:
                    if kind == "access":
                        match = ACCESS_LOG.match(line)
                        if not match:
                            continue
                        stamp, path, status, seconds, upstream = match.groups()
                        try:
                            stamp = parse_utc(stamp)
                        except ValueError:
                            continue
                        if not since <= stamp <= until:
                            continue
                        parsed += 1
                        if path in {"/", "/index.html"}:
                            route = "site"
                        elif path == "/api/health":
                            route = "api_health"
                        elif path.startswith("/api/"):
                            route = "api_other"
                        else:
                            route = "other"
                        key = (minute(stamp), route, int(status))
                        counts[key] += 1
                        max_upstream = max((float(value) for value in re.findall(r"\d+(?:\.\d+)?", upstream)),
                                           default=None)
                        max_request, prior_upstream = longest.get(key, (0.0, None))
                        upstreams = [x for x in (max_upstream, prior_upstream) if x is not None]
                        longest[key] = max(float(seconds), max_request), max(upstreams, default=None)
                    else:
                        try:
                            stamp = datetime.strptime(line[:19], "%Y/%m/%d %H:%M:%S").astimezone(timezone.utc)
                        except ValueError:
                            continue
                        if not since <= stamp <= until:
                            continue
                        parsed += 1
                        for event, signature in NGINX_ERRORS.items():
                            if signature in line.lower():
                                counts[(minute(stamp), event)] += 1
        except (OSError, EOFError):
            failed += 1

    rows = []
    for key, count in sorted(counts.items()):
        if kind == "access":
            stamp, route, status = key
            request, upstream = longest[key]
            rows.append({"utc_minute": stamp, "route": route, "status": status, "count": count,
                         "max_request_seconds": request, "max_upstream_seconds": upstream})
        else:
            stamp, event = key
            rows.append({"utc_minute": stamp, "event": event, "count": count})
    return {"readable_files": readable, "read_errors": failed, "rows_in_window": parsed, "counts": rows}


def journal_summary(since, until, selectors):
    command = ["journalctl", "--no-pager", "-o", "json",
               "--since", since.strftime("%Y-%m-%d %H:%M:%S UTC"),
               "--until", until.strftime("%Y-%m-%d %H:%M:%S UTC"), *selectors]
    counts = Counter()
    read_rows = 0
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          text=True, errors="replace") as process:
        for line in process.stdout:
            try:
                entry = json.loads(line)
                stamp = datetime.fromtimestamp(int(entry["__REALTIME_TIMESTAMP"]) / 1_000_000, timezone.utc)
            except (ValueError, KeyError, TypeError):
                continue
            read_rows += 1
            unit = entry.get("UNIT") or entry.get("_SYSTEMD_UNIT")
            source = unit if unit in UNITS else "kernel" if entry.get("_TRANSPORT") == "kernel" else "system"
            message = str(entry.get("MESSAGE", "")).lower()
            if source in UNITS and entry.get("_COMM") == "systemd":
                if message.startswith("started "):
                    counts[(minute(stamp), source, "unit_started")] += 1
                elif message.startswith("stopped "):
                    counts[(minute(stamp), source, "unit_stopped")] += 1
            for event, signature in JOURNAL_EVENTS.items():
                if signature in message:
                    counts[(minute(stamp), source, event)] += 1
            if "killed process" in message and "out of memory" in message and JOURNAL_EVENTS["oom"] not in message:
                counts[(minute(stamp), source, "oom")] += 1
        code = process.wait()
    return {"journalctl_exit": code, "records_seen": read_rows, "counts": [
        {"utc_minute": stamp, "source": source, "event": event, "count": count}
        for (stamp, source, event), count in sorted(counts.items())
    ]}


def resource_history(since, until):
    sadf = shutil.which("sadf")
    if not sadf:
        return {"source": "sysstat", "status": "tool_missing", "samples": []}
    days = (until.date() - since.date()).days + 1
    dates = [since.date() + timedelta(days=offset) for offset in range(days)]
    files = set()
    for day in dates:
        for directory in (Path("/var/log/sysstat"), Path("/var/log/sa")):
            for name in (day.strftime("sa%d"), day.strftime("sa%Y%m%d")):
                candidate = directory / name
                if candidate.is_file():
                    files.add(candidate)
    samples = {}
    read_errors = 0
    for file in sorted(files):
        try:
            result = subprocess.run([sadf, "-j", str(file), "--", "-u", "-r", "-q"],
                                    capture_output=True, check=True, timeout=15)
            hosts = json.loads(result.stdout)["sysstat"]["hosts"]
            for host in hosts:
                for record in host["statistics"]:
                    stamp_fields = record["timestamp"]
                    stamp = parse_utc(stamp_fields["date"] + "T" + stamp_fields["time"] + "Z")
                    if not since <= stamp <= until:
                        continue
                    cpu = next((row for row in record.get("cpu-load", []) if row.get("cpu") == "all"), {})
                    memory, queue = record.get("memory", {}), record.get("queue", {})
                    samples[stamp] = {
                        "checked_utc": stamp.isoformat(),
                        "cpu_idle_percent": cpu.get("idle"), "cpu_iowait_percent": cpu.get("iowait"),
                        "cpu_steal_percent": cpu.get("steal"), "ram_available_kib": memory.get("avail", memory.get("kbavail")),
                        "ram_used_percent": memory.get("memused-percent"),
                        "load_1m": queue.get("ldavg-1"),
                    }
        except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError):
            read_errors += 1
    return {"source": "sysstat", "log_files": len(files), "read_errors": read_errors,
            "samples": [samples[stamp] for stamp in sorted(samples)]}



def nginx_inventory():
    config_dir = Path("/etc/nginx")
    files = [config_dir / "nginx.conf", *config_dir.glob("sites-enabled/*"),
             *config_dir.glob("conf.d/*.conf")]
    domains, proxy_timeouts = set(), {}
    for file in files:
        try:
            if not file.is_file() or file.stat().st_size > 1_048_576:
                continue
            config = re.sub(r"(?m)^[ \\t]*#.*$", "", file.read_text(encoding="utf-8", errors="replace"))
        except OSError:
            continue
        for line in re.findall(r"(?m)^[ \\t]*server_name[ \\t]+([^;#]+);", config):
            domains.update(name.lower() for name in line.split()
                           if re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]*\\.[a-zA-Z]{2,}", name))
        if "vputipoputka.ru" in config:
            for name, value in re.findall(r"(?m)^[ \\t]*proxy_(connect|send|read)_timeout[ \\t]+(\\d+[hmsd]?);", config):
                proxy_timeouts.setdefault(name, set()).add(value)
    return {"server_names": sorted(domains),
            "po_puti_configured_proxy_timeouts": {key: sorted(values) for key, values in proxy_timeouts.items()}}

def current_units():
    fields = ("Id", "ActiveState", "ActiveEnterTimestamp", "Restart", "NRestarts")
    monitored = (*UNITS, "po-puti-health.timer", "sysstat.service")
    try:
        result = subprocess.run(
            ["systemctl", "--no-pager", "--timestamp=utc", "show",
             *[option for field in fields for option in ("-p", field)], *monitored],
            capture_output=True, text=True, timeout=8, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return {"systemctl_exit": None, "units": {}}
    states = {}
    for block in result.stdout.split("\n\n"):
        values = dict(line.split("=", 1) for line in block.splitlines() if "=" in line)
        unit = values.get("Id")
        if unit in monitored:
            states[unit] = {field: values.get(field) for field in fields if field != "Id"}
    return {"systemctl_exit": result.returncode, "units": states}


def tcp_totals():
    names = {"ListenOverflows", "ListenDrops", "TCPReqQFullDoCookies",
             "TCPReqQFullDrop", "TCPSynRetrans", "TCPTimeouts"}
    try:
        lines = Path("/proc/net/netstat").read_text(encoding="ascii").splitlines()
    except OSError:
        return {}
    for header, data in zip(lines[::2], lines[1::2]):
        if header.startswith("TcpExt:") and data.startswith("TcpExt:"):
            return {key: int(value) for key, value in zip(header.split()[1:], data.split()[1:]) if key in names}
    return {}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", required=True, type=parse_utc)
    parser.add_argument("--until", required=True, type=parse_utc)
    args = parser.parse_args()
    if not timedelta(0) < args.until - args.since <= timedelta(days=1):
        parser.error("select an increasing UTC window of at most 24 hours")
    selectors = [item for unit in UNITS for item in ("-u", unit)]
    print(json.dumps({
        "since_utc": args.since.isoformat(), "until_utc": args.until.isoformat(),
        "nginx_access": nginx_summary(args.since, args.until, "access"),
        "nginx_errors": nginx_summary(args.since, args.until, "error"),
        "service_journal": journal_summary(args.since, args.until, selectors),
        "kernel_journal": journal_summary(args.since, args.until, ["_TRANSPORT=kernel"]),
        "resource_history": resource_history(args.since, args.until),
        "current_resources": snapshot(Path("/")),
        "current_units": current_units(),
        "configured_nginx": nginx_inventory(),
        "tcp_counters_since_boot": tcp_totals(),
    }, indent=2))


if __name__ == "__main__":
    main()
