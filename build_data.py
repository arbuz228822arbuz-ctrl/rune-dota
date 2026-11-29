#!/usr/bin/env python3
"""Build the hero snapshot used by the site from the public OpenDota API.

The snapshot contains only aggregate hero statistics. Item builds, matchups
and skill orders are fetched on demand by server.py and cached on disk.
"""

from __future__ import annotations

import json
import statistics
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
RAW = DATA / "raw"
CACHE = DATA / "cache"
for folder in (DATA, RAW, CACHE):
    folder.mkdir(parents=True, exist_ok=True)

API = "https://api.opendota.com/api"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)
HEADERS = {"User-Agent": USER_AGENT, "Accept": "application/json"}


def fetch_json(url: str, timeout: int = 60, retries: int = 3):
    last_error = None
    for attempt in range(retries):
        try:
            request = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001 - network retries
            last_error = exc
            if attempt + 1 < retries:
                time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {url}: {last_error}")


def write_json(path: Path, payload) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    tmp.replace(path)


def load_or_fetch(name: str, url: str, max_age: int = 6 * 3600):
    path = RAW / f"{name}.json"
    if path.exists() and time.time() - path.stat().st_mtime < max_age:
        return json.loads(path.read_text(encoding="utf-8"))
    payload = fetch_json(url)
    write_json(path, payload)
    return payload


def as_int(value) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def as_float(value) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def winrate(picks: int, wins: int) -> float:
    return round(wins * 100.0 / picks, 2) if picks else 0.0


def pick_rate(picks: int, total_picks: int) -> float:
    # Ten heroes are picked in every match, so convert the share of all hero
    # picks into the percentage of matches that picked this hero.
    return round(picks * 1000.0 / total_picks, 2) if total_picks else 0.0


def winrate_trend(pick_trend, win_trend) -> float:
    try:
        picks = [as_float(value) for value in pick_trend]
        wins = [as_float(value) for value in win_trend]
        if len(picks) < 4 or len(picks) != len(wins):
            return 0.0
        recent_picks = sum(picks[-3:])
        recent_wins = sum(wins[-3:])
        older_picks = sum(picks[:-3])
        older_wins = sum(wins[:-3])
        if not recent_picks or not older_picks:
            return 0.0
        return round((recent_wins / recent_picks - older_wins / older_picks) * 100, 2)
    except (TypeError, ValueError):
        return 0.0


def z_scores(values: list[float]) -> list[float]:
    mean = statistics.fmean(values)
    spread = statistics.pstdev(values)
    if not spread:
        return [0.0 for _ in values]
    return [(value - mean) / spread for value in values]


def main() -> None:
    print("Fetching OpenDota data...")
    hero_stats = load_or_fetch("hero_stats", f"{API}/heroStats")
    # Constants are refreshed less often.
    load_or_fetch("heroes", f"{API}/constants/heroes", max_age=24 * 3600)
    load_or_fetch("items", f"{API}/constants/items", max_age=24 * 3600)
    load_or_fetch("abilities", f"{API}/constants/abilities", max_age=24 * 3600)
    load_or_fetch("hero_abilities", f"{API}/constants/hero_abilities", max_age=24 * 3600)
    load_or_fetch("ability_ids", f"{API}/constants/ability_ids", max_age=24 * 3600)
    load_or_fetch("item_ids", f"{API}/constants/item_ids", max_age=24 * 3600)

    total_pub_picks = sum(as_int(hero.get("pub_pick")) for hero in hero_stats)
    total_pro_picks = sum(as_int(hero.get("pro_pick")) for hero in hero_stats)

    heroes: list[dict] = []
    for hero in hero_stats:
        pub_pick = as_int(hero.get("pub_pick"))
        pub_win = as_int(hero.get("pub_win"))
        pro_pick = as_int(hero.get("pro_pick"))
        pro_win = as_int(hero.get("pro_win"))

        heroes.append(
            {
                "id": as_int(hero.get("id")),
                "name": hero.get("name", ""),
                "localized_name": hero.get("localized_name", ""),
                "aliases": hero.get("aliases") or [],
                "primary_attr": hero.get("primary_attr", "all"),
                "attack_type": hero.get("attack_type", ""),
                "roles": hero.get("roles") or [],
                "img": hero.get("img", ""),
                "icon": hero.get("icon", ""),
                "base_health": as_int(hero.get("base_health")),
                "base_health_regen": as_float(hero.get("base_health_regen")),
                "base_mana": as_int(hero.get("base_mana")),
                "base_mana_regen": as_float(hero.get("base_mana_regen")),
                "base_armor": as_float(hero.get("base_armor")),
                "base_mr": as_int(hero.get("base_mr")),
                "base_attack_min": as_int(hero.get("base_attack_min")),
                "base_attack_max": as_int(hero.get("base_attack_max")),
                "base_attack_time": as_float(hero.get("base_attack_time")),
                "attack_rate": as_float(hero.get("attack_rate")),
                "attack_point": as_float(hero.get("attack_point")),
                "base_str": as_int(hero.get("base_str")),
                "base_agi": as_int(hero.get("base_agi")),
                "base_int": as_int(hero.get("base_int")),
                "str_gain": as_float(hero.get("str_gain")),
                "agi_gain": as_float(hero.get("agi_gain")),
                "int_gain": as_float(hero.get("int_gain")),
                "move_speed": as_int(hero.get("move_speed")),
                "attack_range": as_int(hero.get("attack_range")),
                "projectile_speed": as_int(hero.get("projectile_speed")),
                "turn_rate": as_float(hero.get("turn_rate")),
                "legs": as_int(hero.get("legs")),
                "day_vision": as_int(hero.get("day_vision")),
                "night_vision": as_int(hero.get("night_vision")),
                "cm_enabled": bool(hero.get("cm_enabled")),
                "pub_pick": pub_pick,
                "pub_win": pub_win,
                "pro_pick": pro_pick,
                "pro_win": pro_win,
                "winrate": winrate(pub_pick, pub_win),
                "pickrate": pick_rate(pub_pick, total_pub_picks),
                "pro_winrate": winrate(pro_pick, pro_win),
                "pro_pickrate": pick_rate(pro_pick, total_pro_picks),
                "trend": winrate_trend(
                    hero.get("pub_pick_trend"), hero.get("pub_win_trend")
                ),
            }
        )

    winrate_values = [hero["winrate"] for hero in heroes]
    pickrate_values = [hero["pickrate"] for hero in heroes]
    winrate_z = z_scores(winrate_values)
    pickrate_z = z_scores(pickrate_values)

    for index, hero in enumerate(heroes):
        hero["_score"] = 0.7 * winrate_z[index] + 0.3 * pickrate_z[index]

    ranked = sorted(heroes, key=lambda item: item["_score"], reverse=True)
    count = len(ranked)
    for rank, hero in enumerate(ranked):
        percentile = rank / (count - 1) if count > 1 else 0.0
        hero["rank"] = rank + 1
        hero["meta_score"] = round(100 * (1 - percentile), 1)
        if percentile < 0.08:
            hero["tier"] = "S"
        elif percentile < 0.30:
            hero["tier"] = "A"
        elif percentile < 0.65:
            hero["tier"] = "B"
        else:
            hero["tier"] = "C"
        hero.pop("_score", None)

    snapshot = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "OpenDota",
        "totals": {
            "heroes": count,
            "pub_picks": total_pub_picks,
            "pro_picks": total_pro_picks,
        },
        "heroes": ranked,
    }
    write_json(DATA / "snapshot.json", snapshot)

    tier_counts = {tier: 0 for tier in ("S", "A", "B", "C")}
    for hero in ranked:
        tier_counts[hero["tier"]] += 1
    print(f"Saved {count} heroes. Tiers: {tier_counts}")
    print(f"Snapshot: {DATA / 'snapshot.json'}")


if __name__ == "__main__":
    main()
