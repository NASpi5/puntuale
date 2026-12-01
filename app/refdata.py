"""Bundled reference data: airports (mwgg/Airports, MIT), GB stations (davwheat/uk-railway-stations, ODbL),
airline IATA->ICAO codes. Loaded once, searched in memory, never sent anywhere."""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

DATA = Path(__file__).parent / "data"


@lru_cache(maxsize=1)
def _airports() -> dict[str, dict]:
    raw = json.loads((DATA / "airports.json").read_text(encoding="utf-8"))
    fields = raw["fields"]
    return {r[0]: dict(zip(fields, r)) for r in raw["rows"]}


@lru_cache(maxsize=1)
def _airports_by_icao() -> dict[str, dict]:
    return {a["icao"]: a for a in _airports().values() if a.get("icao")}


@lru_cache(maxsize=1)
def _stations() -> dict[str, dict]:
    raw = json.loads((DATA / "uk_stations.json").read_text(encoding="utf-8"))
    fields = raw["fields"]
    return {r[0]: dict(zip(fields, r)) for r in raw["rows"]}


@lru_cache(maxsize=1)
def airlines() -> dict[str, str]:
    return json.loads((DATA / "airlines.json").read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def airlines_icao_to_iata() -> dict[str, str]:
    return {v: k for k, v in airlines().items()}


def airport(code: str | None) -> dict | None:
    if not code:
        return None
    code = code.strip().upper()
    return _airports().get(code) or _airports_by_icao().get(code)


def station(crs: str | None) -> dict | None:
    return _stations().get((crs or "").strip().upper())


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9 ]", "", (s or "").lower())


def search_stations(q: str, limit: int = 8) -> list[dict]:
    q = (q or "").strip()
    if not q:
        return []
    qn = _norm(q)
    exact = station(q) if len(q) == 3 else None
    starts, contains = [], []
    for s in _stations().values():
        n = _norm(s["name"])
        if n.startswith(qn):
            starts.append(s)
        elif qn in n:
            contains.append(s)
    out = ([exact] if exact else []) + sorted(starts, key=lambda s: len(s["name"])) + sorted(contains, key=lambda s: len(s["name"]))
    seen, res = set(), []
    for s in out:
        if s["crs"] not in seen:
            seen.add(s["crs"])
            res.append(s)
    return res[:limit]


def search_airports(q: str, limit: int = 8) -> list[dict]:
    q = (q or "").strip()
    if not q:
        return []
    exact = airport(q) if len(q) in (3, 4) else None
    qn = _norm(q)
    hits = []
    for a in _airports().values():
        if qn in _norm(a["name"]) or qn == _norm(a["city"]) or _norm(a["city"]).startswith(qn):
            hits.append(a)
    hits.sort(key=lambda a: (0 if _norm(a["city"]).startswith(qn) else 1, len(a["name"])))
    out = ([exact] if exact else []) + [h for h in hits if not exact or h["iata"] != exact["iata"]]
    return out[:limit]


FLIGHT_RE = re.compile(r"^([A-Z]{3}|[A-Z0-9]{2})\s*0*(\d{1,4}[A-Z]?)$")


def split_flight_number(s: str) -> tuple[str, str] | None:
    """'FR 08346' -> ('FR', '8346'); 'RYR8346' -> ('RYR', '8346'); 'U28346' -> ('U2', '8346')."""
    m = FLIGHT_RE.match((s or "").strip().upper().replace("-", ""))
    if not m:
        return None
    return m.group(1), m.group(2)


def flight_key(s: str) -> str | None:
    """Canonical IATA-style key used for storing history ('FR8346')."""
    parts = split_flight_number(s)
    if not parts:
        return None
    airline, num = parts
    if len(airline) == 3:
        airline = airlines_icao_to_iata().get(airline, airline)
    return f"{airline}{num}"


def flightaware_ident(s: str, airline_icao: str | None = None) -> str | None:
    """FlightAware recommends ICAO idents ('RYR8346') to avoid ambiguity."""
    parts = split_flight_number(s)
    if not parts:
        return None
    airline, num = parts
    if len(airline) == 3:
        return f"{airline}{num}"
    icao = airline_icao or airlines().get(airline)
    return f"{icao}{num}" if icao else f"{airline}{num}"
