#!/usr/bin/env python3
"""Read Linux CPU, RAM and disk usage into a short, anonymized record."""
import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import shutil
import time


def cpu_ticks():
    with Path("/proc/stat").open(encoding="ascii") as stat:
        return [int(value) for value in next(stat).split()[1:9]]


def snapshot(filesystem):
    before = cpu_ticks()
    time.sleep(1)
    after = cpu_ticks()
    ticks = [max(0, end - start) for start, end in zip(before, after)]
    total = sum(ticks)
    idle, wait, steal = ticks[3], ticks[4], ticks[7]
    mem = {}
    with Path("/proc/meminfo").open(encoding="ascii") as info:
        for line in info:
            key, _, value = line.partition(":")
            if key in {"MemTotal", "MemAvailable", "SwapTotal", "SwapFree"}:
                mem[key] = int(value.split()[0]) // 1024
    disk = shutil.disk_usage(filesystem)
    load = Path("/proc/loadavg").read_text(encoding="ascii").split()
    return {
        "checked_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "cpu_busy_percent": round(100 * (total - idle - wait - steal) / total, 2) if total else None,
        "cpu_iowait_percent": round(100 * wait / total, 2) if total else None,
        "cpu_steal_percent": round(100 * steal / total, 2) if total else None,
        "load_1m": float(load[0]),
        "ram_total_mib": mem["MemTotal"],
        "ram_available_mib": mem["MemAvailable"],
        "swap_total_mib": mem["SwapTotal"],
        "swap_free_mib": mem["SwapFree"],
        "disk_total_bytes": disk.total,
        "disk_available_bytes": disk.free,
        "disk_used_percent": round(100 * disk.used / (disk.used + disk.free), 2)
        if disk.used + disk.free else None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--filesystem", type=Path, default=Path("/"))
    parser.add_argument("--out-dir", type=Path)
    args = parser.parse_args()
    record = snapshot(args.filesystem)
    payload = json.dumps(record)
    if args.out_dir:
        day = record["checked_utc"][:10]
        with (args.out_dir / f"resources-{day}.jsonl").open("a", encoding="utf-8") as file:
            print(payload, file=file)
        cutoff = (datetime.fromisoformat(day).date() - timedelta(days=35)).isoformat()
        for file in args.out_dir.glob("resources-*.jsonl"):
            match = re.fullmatch(r"resources-(\d{4}-\d\d-\d\d)\.jsonl", file.name)
            if match and match[1] < cutoff:
                file.unlink(missing_ok=True)
    else:
        print(payload)


if __name__ == "__main__":
    main()
