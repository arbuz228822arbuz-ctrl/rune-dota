#!/usr/bin/env python3
"""Download Dota 2 artwork used by the site into public/img/.

Hotlinking the Steam CDN works, but it is slow and occasionally resets
connections. Keeping a local copy makes the site instant and reliable.
The script is resumable: existing files are skipped, hero art goes first.
"""

from __future__ import annotations

import json
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "data" / "raw"
PUBLIC_IMG = ROOT / "public" / "img"
HOSTS = (
    "https://cdn.cloudflare.steamstatic.com",
    "https://cdn.akamai.steamstatic.com",
    "https://steamcdn-a.akamaihd.net",
)
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)


def load_json(name: str):
    path = RAW / name
    if not path.exists():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def filename(path: str) -> str:
    return path.split("?", 1)[0].rsplit("/", 1)[-1]


def collect_heroes() -> list[tuple[str, str, str]]:
    tasks = []
    heroes = load_json("heroes.json")
    for hero in heroes.values() if isinstance(heroes, dict) else heroes:
        for kind, key in (("heroes", "img"), ("hero_icons", "icon")):
            path = hero.get(key) or ""
            name = filename(path)
            if name:
                tasks.append((kind, path, name))
    return tasks


def collect_catalog(filename_key: str, kind: str) -> list[tuple[str, str, str]]:
    tasks = []
    catalog = load_json(filename_key)
    for entry in catalog.values() if isinstance(catalog, dict) else catalog:
        path = entry.get("img") or ""
        name = filename(path)
        if name:
            tasks.append((kind, path, name))
    return tasks


def collect_abilities() -> list[tuple[str, str, str]]:
    """Only abilities that belong to heroes (skip creeps, couriers, bosses)."""
    hero_abilities = load_json("hero_abilities.json")
    catalog = load_json("abilities.json")
    keys: set[str] = set()
    for entry in hero_abilities.values():
        keys.update(entry.get("abilities") or [])
        for talent in entry.get("talents") or []:
            name = talent.get("name")
            if name:
                keys.add(name)
    tasks = []
    for key in sorted(keys):
        path = (catalog.get(key) or {}).get("img") or ""
        name = filename(path)
        if name:
            tasks.append(("abilities", path, name))
    return tasks


def download(task: tuple[str, str, str]) -> tuple[str, int, str]:
    kind, remote, name = task
    folder = PUBLIC_IMG / kind
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / name
    if target.exists() and target.stat().st_size > 0:
        return (name, 0, "cached")

    clean = remote.split("?", 1)[0]
    last_error = ""
    for host in HOSTS:
        for attempt in range(2):
            try:
                request = urllib.request.Request(
                    host + clean, headers={"User-Agent": USER_AGENT}
                )
                with urllib.request.urlopen(request, timeout=12) as response:
                    body = response.read()
                if not body:
                    raise RuntimeError("empty response")
                target.write_bytes(body)
                return (name, len(body), "ok")
            except Exception as exc:  # noqa: BLE001 - retry network errors
                last_error = str(exc)
                time.sleep(0.3)
    return (name, 0, f"failed: {last_error}")


def run(tasks: list[tuple[str, str, str]], label: str) -> tuple[int, int, int]:
    if not tasks:
        return (0, 0, 0)
    total = 0
    failed = 0
    done = 0
    with ThreadPoolExecutor(max_workers=8) as pool:
        futures = [pool.submit(download, task) for task in tasks]
        for future in as_completed(futures):
            name, size, status = future.result()
            done += 1
            total += size
            if status.startswith("failed"):
                failed += 1
                print(f"  ! {name}: {status}", flush=True)
            elif done % 25 == 0:
                print(f"  {label}: {done}/{len(tasks)}…", flush=True)
    print(f"{label}: done {done}, failed {failed}, {total / 1024 / 1024:.1f} MB", flush=True)
    return (done, failed, total)


def main() -> None:
    started = time.time()
    groups = [
        ("heroes", collect_heroes()),
        ("items", collect_catalog("items.json", "items")),
        ("abilities", collect_abilities()),
    ]
    total_failed = 0
    for label, tasks in groups:
        print(f"\n{label}: {len(tasks)} images", flush=True)
        _done, failed, _size = run(tasks, label)
        total_failed += failed
    print(f"\nFinished in {time.time() - started:.0f}s, failed: {total_failed}", flush=True)


if __name__ == "__main__":
    main()
