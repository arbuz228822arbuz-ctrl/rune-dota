#!/usr/bin/env python3
"""RUNE — a fast, good-looking Dota 2 meta site.

The server uses only the Python standard library. It serves the static
frontend and a small JSON API backed by the public OpenDota endpoints.
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "public"
DATA = ROOT / "data"
RAW = DATA / "raw"
CACHE = DATA / "cache"
SNAPSHOT = DATA / "snapshot.json"
for folder in (DATA, RAW, CACHE):
    folder.mkdir(parents=True, exist_ok=True)

API = "https://api.opendota.com/api"
CDN = "https://cdn.akamai.steamstatic.com"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)
HEADERS = {"User-Agent": USER_AGENT, "Accept": "application/json"}
DETAIL_TTL = 30 * 60
DISK_TTL = 6 * 3600
SKILL_TTL = 24 * 3600


def load_json(path: Path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def save_json(path: Path, payload) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    tmp.replace(path)


def fetch_json(url: str, timeout: int = 30, retries: int = 2):
    last_error = None
    for attempt in range(retries):
        try:
            request = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001 - network retries
            last_error = exc
            if attempt + 1 < retries:
                time.sleep(1.0 * (attempt + 1))
    raise RuntimeError(f"Failed to fetch {url}: {last_error}")


def clean_text(value) -> str:
    """Remove Valve's template tokens and HTML from display strings."""
    text = str(value or "")
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\{[^}]+\}", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    if text.startswith("+") and not re.search(r"\d", text):
        text = text.lstrip("+ ").strip()
    return text


def local_image(path: str, kind: str) -> str:
    """Use the local image copy when it exists, otherwise the Steam CDN."""
    if not path:
        return ""
    if path.startswith("/img/"):
        return path
    clean = path.split("?", 1)[0]
    name = clean.rsplit("/", 1)[-1]
    if not name:
        return ""
    if (PUBLIC / "img" / kind / name).is_file():
        return f"/img/{kind}/{name}"
    return CDN + clean


def normalize_hero(hero: dict) -> dict:
    hero = dict(hero)
    hero["img"] = local_image(hero.get("img", ""), "heroes")
    hero["icon"] = local_image(hero.get("icon", ""), "hero_icons")
    return hero


def read_cache(name: str, ttl: int):
    path = CACHE / name
    if path.exists() and time.time() - path.stat().st_mtime < ttl:
        return load_json(path)
    return None


def write_cache(name: str, payload) -> None:
    save_json(CACHE / name, payload)


def cached_fetch(name: str, url: str, ttl: int = DISK_TTL, timeout: int = 30):
    cached = read_cache(name, ttl)
    if cached is not None:
        return cached
    try:
        payload = fetch_json(url, timeout=timeout)
        write_cache(name, payload)
        return payload
    except Exception:
        stale = load_json(CACHE / name)
        if stale is not None:
            return stale
        raise


class DataStore:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.detail_cache: dict[int, tuple[float, dict]] = {}
        self.skill_locks: dict[int, threading.Lock] = {}
        self.refreshing = False
        self.snapshot = load_json(SNAPSHOT)
        if not self.snapshot:
            self._build_snapshot()
        self.heroes = [normalize_hero(hero) for hero in self.snapshot.get("heroes", [])]
        self.hero_by_id = {hero["id"]: hero for hero in self.heroes}

        self.items = load_json(RAW / "items.json", {}) or {}
        self.item_ids = load_json(RAW / "item_ids.json", {}) or {}
        self.abilities = load_json(RAW / "abilities.json", {}) or {}
        self.ability_ids = load_json(RAW / "ability_ids.json", {}) or {}
        self.hero_abilities = load_json(RAW / "hero_abilities.json", {}) or {}

        self.item_by_id: dict[int, tuple[str, dict]] = {}
        for key, item in self.items.items():
            item_id = item.get("id")
            if item_id is not None:
                try:
                    self.item_by_id[int(item_id)] = (key, item)
                except (TypeError, ValueError):
                    continue

        self.updated_at = self.snapshot.get("generated_at", "")
        self.source = self.snapshot.get("source", "OpenDota")

    def _build_snapshot(self) -> None:
        print("Snapshot missing — building from OpenDota...")
        try:
            import build_data

            build_data.main()
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError(f"Could not build the data snapshot: {exc}") from exc
        self.snapshot = load_json(SNAPSHOT)

    # ------------------------------------------------------------------
    # Base data
    # ------------------------------------------------------------------
    def meta_payload(self) -> dict:
        with self.lock:
            heroes = self.heroes
            tier_counts = {tier: 0 for tier in ("S", "A", "B", "C")}
            for hero in heroes:
                tier_counts[hero["tier"]] += 1
            return {
                "generated_at": self.updated_at,
                "source": self.source,
                "totals": self.snapshot.get("totals", {}),
                "tier_counts": tier_counts,
                "heroes": heroes,
            }

    def status_payload(self) -> dict:
        with self.lock:
            return {
                "ok": True,
                "source": self.source,
                "generated_at": self.updated_at,
                "heroes": len(self.heroes),
                "cached_details": len(self.detail_cache),
                "refreshing": self.refreshing,
            }

    def refresh_snapshot(self) -> None:
        with self.lock:
            if self.refreshing:
                return
            self.refreshing = True
        try:
            import build_data

            build_data.main()
            snapshot = load_json(SNAPSHOT)
            if snapshot:
                with self.lock:
                    self.snapshot = snapshot
                    self.heroes = [normalize_hero(hero) for hero in snapshot.get("heroes", [])]
                    self.hero_by_id = {hero["id"]: hero for hero in self.heroes}
                    self.updated_at = snapshot.get("generated_at", "")
                    self.detail_cache.clear()
            print("Snapshot refreshed.")
        except Exception as exc:  # noqa: BLE001
            print(f"Snapshot refresh failed: {exc}")
        finally:
            with self.lock:
                self.refreshing = False

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------
    def item_payload(self, raw_id) -> dict | None:
        try:
            item_id = int(raw_id)
        except (TypeError, ValueError):
            return None
        pair = self.item_by_id.get(item_id)
        if not pair:
            return None
        key, item = pair
        description = ""
        abilities = item.get("abilities") or []
        if abilities and isinstance(abilities, list):
            description = abilities[0].get("description", "") or ""
        if not description:
            description = item.get("notes", "") or item.get("hint", "") or ""
        return {
            "key": key,
            "id": item_id,
            "name": clean_text(item.get("dname") or key.replace("_", " ").title()),
            "cost": int(item.get("cost") or 0),
            "img": local_image(item.get("img", ""), "items"),
            "qual": item.get("qual", ""),
            "desc": clean_text(description),
        }

    def normalize_items(self, category, limit: int) -> list[dict]:
        if not category:
            return []
        try:
            max_count = max(int(value) for value in category.values())
        except ValueError:
            max_count = 1
        rows: list[dict] = []
        for raw_id, count in sorted(
            category.items(), key=lambda pair: int(pair[1]), reverse=True
        )[:limit]:
            item = self.item_payload(raw_id)
            if not item:
                continue
            item["count"] = int(count)
            item["share"] = round(int(count) * 100.0 / max(1, max_count), 1)
            rows.append(item)
        return rows

    def build_payload(self, popularity: dict) -> dict:
        start = self.normalize_items(popularity.get("start_game_items"), 6)
        early = self.normalize_items(popularity.get("early_game_items"), 6)
        core = self.normalize_items(popularity.get("mid_game_items"), 8)
        late = self.normalize_items(popularity.get("late_game_items"), 8)

        used = {item["key"] for item in core} | {item["key"] for item in late}
        combined: dict[int, int] = defaultdict(int)
        for source in ("mid_game_items", "late_game_items"):
            for raw_id, count in (popularity.get(source) or {}).items():
                try:
                    combined[int(raw_id)] += int(count)
                except (TypeError, ValueError):
                    continue
        situational_source = {
            raw_id: count for raw_id, count in combined.items() if str(raw_id) not in used
        }
        situational: list[dict] = []
        for raw_id, count in sorted(
            situational_source.items(), key=lambda pair: pair[1], reverse=True
        ):
            item = self.item_payload(raw_id)
            if not item or item["cost"] < 2000:
                continue
            item["count"] = count
            situational.append(item)
            if len(situational) >= 6:
                break
        max_sit = max((item["count"] for item in situational), default=1)
        for item in situational:
            item["share"] = round(item["count"] * 100.0 / max(1, max_sit), 1)

        return {
            "start": start,
            "early": early,
            "core": core,
            "late": late,
            "situational": situational,
        }

    def ability_payload(self, key: str) -> dict | None:
        ability = self.abilities.get(key)
        if not ability:
            return None
        return {
            "key": key,
            "name": clean_text(ability.get("dname") or key.replace("_", " ").title()),
            "desc": clean_text(ability.get("desc") or ""),
            "img": local_image(ability.get("img", ""), "abilities"),
            "mc": ability.get("mc"),
            "cd": ability.get("cd"),
            "behavior": clean_text(ability.get("behavior", "")),
            "dmg_type": clean_text(ability.get("dmg_type", "")),
            "attrib": ability.get("attrib") or [],
        }

    def abilities_for(self, hero: dict) -> list[dict]:
        hero_abilities = self.hero_abilities.get(hero.get("name", ""), {})
        result: list[dict] = []
        for key in hero_abilities.get("abilities", []):
            if key == "generic_hidden":
                continue
            payload = self.ability_payload(key)
            if payload:
                result.append(payload)
        return result

    def talents_for(self, hero: dict) -> list[dict]:
        hero_abilities = self.hero_abilities.get(hero.get("name", ""), {})
        level_names = {1: 10, 2: 15, 3: 20, 4: 25}
        grouped: dict[int, list[dict]] = defaultdict(list)
        for talent in hero_abilities.get("talents", []):
            key = talent.get("name", "")
            level = int(talent.get("level") or 0)
            if level not in level_names:
                continue
            payload = self.ability_payload(key)
            if payload:
                grouped[level].append(payload)
        return [
            {"level": level_names[level], "options": grouped[level]}
            for level in sorted(grouped)
        ]

    def skill_build_for(self, hero: dict) -> dict:
        hero_id = hero["id"]
        name = f"skill_v2_{hero_id}.json"
        cached = read_cache(name, SKILL_TTL)
        if cached is not None:
            # Older cache entries may contain raw Steam paths.
            for step in cached.get("levels", []):
                step["img"] = local_image(step.get("img", ""), "abilities")
            for ability in cached.get("priority", []):
                ability["img"] = local_image(ability.get("img", ""), "abilities")
            return cached

        sql = (
            "SELECT ability_upgrades_arr, COUNT(*) AS games "
            "FROM player_matches "
            f"WHERE hero_id = {int(hero_id)} AND ability_upgrades_arr IS NOT NULL "
            "GROUP BY ability_upgrades_arr "
            "ORDER BY games DESC "
            "LIMIT 40"
        )
        url = f"{API}/explorer?sql={urllib.parse.quote(sql)}"
        try:
            payload = fetch_json(url, timeout=30, retries=1)
        except Exception:
            return {"levels": [], "priority": [], "games": 0, "available": False}

        rows = payload.get("rows") or []
        if not rows:
            # Do not cache an empty answer: it may be a transient Explorer hiccup.
            return {"levels": [], "priority": [], "games": 0, "available": False}

        priority_counts: dict[str, float] = defaultdict(float)
        total_games = 0.0
        sequence: list = []
        for row in rows:
            row_sequence = row.get("ability_upgrades_arr") or []
            games = float(row.get("games") or 0)
            total_games += games
            if not sequence and row_sequence:
                sequence = row_sequence
            for raw_ability_id in row_sequence:
                try:
                    ability_id = int(raw_ability_id)
                except (TypeError, ValueError):
                    continue
                key = self.ability_ids.get(str(ability_id), "")
                if key and not key.startswith("special_bonus_"):
                    priority_counts[key] += games

        # The upgrade array lists abilities and talents in pick order, but it
        # omits stat upgrades. Walk the known talent levels so the timeline
        # shows real levels instead of raw array indexes.
        talent_levels = (10, 15, 20, 25)
        levels: list[dict] = []
        level = 1
        for raw_ability_id in sequence:
            try:
                ability_id = int(raw_ability_id)
            except (TypeError, ValueError):
                continue
            key = self.ability_ids.get(str(ability_id), "")
            if not key:
                continue
            is_talent = key.startswith("special_bonus_")
            if is_talent:
                while level <= 25 and level not in talent_levels:
                    level += 1
            else:
                while level <= 25 and level in talent_levels:
                    level += 1
            if level > 25:
                break
            ability = self.ability_payload(key)
            if ability:
                levels.append(
                    {
                        "level": level,
                        "type": "talent" if is_talent else "ability",
                        "key": key,
                        "name": ability["name"],
                        "img": ability["img"],
                    }
                )
            level += 1

        priority: list[dict] = []
        for key, weight in sorted(
            priority_counts.items(), key=lambda pair: pair[1], reverse=True
        )[:4]:
            ability = self.ability_payload(key)
            if ability:
                ability["weight"] = round(weight)
                priority.append(ability)

        result = {
            "levels": levels,
            "priority": priority,
            "games": int(total_games),
            "available": bool(levels),
        }
        write_cache(name, result)
        return result

    def matchups_for(self, matchups) -> dict:
        rows: list[dict] = []
        for matchup in matchups or []:
            try:
                enemy = self.hero_by_id.get(int(matchup.get("hero_id")))
                games = int(matchup.get("games_played") or 0)
                wins = int(matchup.get("wins") or 0)
            except (TypeError, ValueError):
                continue
            if not enemy or games < 20:
                continue
            winrate = round(wins * 100.0 / games, 2)
            rows.append(
                {
                    "hero_id": enemy["id"],
                    "name": enemy["localized_name"],
                    "img": enemy["img"],
                    "winrate": winrate,
                    "advantage": round(winrate - 50.0, 2),
                    "games": games,
                }
            )
        rows.sort(key=lambda item: item["winrate"], reverse=True)
        return {
            "good": rows[:8],
            "bad": list(reversed(rows[-8:])),
            "count": len(rows),
        }

    # ------------------------------------------------------------------
    # Hero detail
    # ------------------------------------------------------------------
    def skill_payload(self, hero_id: int) -> dict | None:
        hero = self.hero_by_id.get(hero_id)
        if not hero:
            return None
        return self.skill_build_for(hero)

    def hero_detail(self, hero_id: int) -> dict | None:
        hero = self.hero_by_id.get(hero_id)
        if not hero:
            return None

        now = time.time()
        with self.lock:
            cached = self.detail_cache.get(hero_id)
            if cached and now - cached[0] < DETAIL_TTL:
                return cached[1]

        with ThreadPoolExecutor(max_workers=2) as pool:
            popularity_future = pool.submit(
                cached_fetch,
                f"item_pop_{hero_id}.json",
                f"{API}/heroes/{hero_id}/itemPopularity",
                DISK_TTL,
                15,
            )
            matchups_future = pool.submit(
                cached_fetch,
                f"matchups_{hero_id}.json",
                f"{API}/heroes/{hero_id}/matchups",
                DISK_TTL,
                15,
            )

            def resolve(future, default):
                try:
                    return future.result()
                except Exception:  # noqa: BLE001 - partial data is still useful
                    return default

            popularity = resolve(popularity_future, {})
            matchups = resolve(matchups_future, [])

        payload = {
            "hero": hero,
            "build": self.build_payload(popularity or {}),
            # The skill query is heavy; the frontend requests it lazily.
            "skill": None,
            "abilities": self.abilities_for(hero),
            "talents": self.talents_for(hero),
            "matchups": self.matchups_for(matchups or []),
        }
        with self.lock:
            self.detail_cache[hero_id] = (now, payload)
        return payload


STORE: DataStore


class Handler(BaseHTTPRequestHandler):
    server_version = "RuneMeta/1.0"

    def log_message(self, fmt, *args):  # noqa: A003
        # Keep the console useful but quiet enough for a dev server.
        print(f"[{time.strftime('%H:%M:%S')}] {self.address_string()} {fmt % args}")

    def _send_json(self, payload, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_error_json(self, message: str, status: int = 500) -> None:
        self._send_json({"error": message}, status)

    def _send_file(self, path: Path) -> None:
        if not path.exists() or not path.is_file():
            self._send_error_json("Not found", 404)
            return
        content_type, _encoding = mimetypes.guess_type(str(path))
        if path.suffix == ".js":
            content_type = "text/javascript; charset=utf-8"
        elif path.suffix == ".css":
            content_type = "text/css; charset=utf-8"
        elif path.suffix == ".svg":
            content_type = "image/svg+xml"
        elif path.suffix == ".json":
            content_type = "application/json; charset=utf-8"
        else:
            content_type = (content_type or "application/octet-stream") + (
                "; charset=utf-8" if content_type and content_type.startswith("text/") else ""
            )
        body = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if path.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"):
            self.send_header("Cache-Control", "public, max-age=86400")
        else:
            # The site is edited live during development; avoid stale JS/CSS.
            self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            if path == "/api/meta":
                self._send_json(STORE.meta_payload())
                return
            if path == "/api/status":
                self._send_json(STORE.status_payload())
                return
            if path.startswith("/api/hero/") and path.endswith("/skill"):
                raw_id = path[len("/api/hero/") : -len("/skill")]
                try:
                    hero_id = int(raw_id)
                except ValueError:
                    self._send_error_json("Invalid hero id", 400)
                    return
                skill = STORE.skill_payload(hero_id)
                if skill is None:
                    self._send_error_json("Hero not found", 404)
                    return
                self._send_json(skill)
                return
            if path.startswith("/api/hero/"):
                raw_id = path.rsplit("/", 1)[-1]
                try:
                    hero_id = int(raw_id)
                except ValueError:
                    self._send_error_json("Invalid hero id", 400)
                    return
                detail = STORE.hero_detail(hero_id)
                if not detail:
                    self._send_error_json("Hero not found", 404)
                    return
                self._send_json(detail)
                return
            if path.startswith("/api/"):
                self._send_error_json("Unknown API endpoint", 404)
                return

            if path in ("", "/"):
                self._send_file(PUBLIC / "index.html")
                return

            candidate = (PUBLIC / path.lstrip("/")).resolve()
            try:
                candidate.relative_to(PUBLIC.resolve())
            except ValueError:
                self._send_error_json("Forbidden", 403)
                return
            if candidate.is_file():
                self._send_file(candidate)
            elif "." not in Path(path).name:
                # SPA fallback for clean URLs.
                self._send_file(PUBLIC / "index.html")
            else:
                self._send_error_json("Not found", 404)
        except BrokenPipeError:
            pass
        except Exception as exc:  # noqa: BLE001
            print(f"Server error: {exc}")
            self._send_error_json("Internal server error", 500)

    def do_POST(self):  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/refresh":
            with STORE.lock:
                if STORE.refreshing:
                    self._send_json({"started": False, "message": "Already refreshing"})
                    return
            thread = threading.Thread(target=STORE.refresh_snapshot, daemon=True)
            thread.start()
            self._send_json({"started": True})
            return
        self._send_error_json("Not found", 404)


def auto_refresh_loop() -> None:
    """Keep the snapshot reasonably fresh without blocking requests."""
    while True:
        time.sleep(6 * 3600)
        try:
            STORE.refresh_snapshot()
        except Exception as exc:  # noqa: BLE001 - keep the loop alive
            print(f"Auto refresh failed: {exc}")


def main() -> None:
    global STORE
    parser = argparse.ArgumentParser(description="RUNE — Dota 2 meta site")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument(
        "--port", type=int, default=int(os.environ.get("PORT", "8000"))
    )
    args = parser.parse_args()

    STORE = DataStore()
    threading.Thread(target=auto_refresh_loop, daemon=True).start()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"RUNE is running at http://{args.host}:{args.port}")
    print(f"Data snapshot: {STORE.updated_at} · {len(STORE.heroes)} heroes")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
