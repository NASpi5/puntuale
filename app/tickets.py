"""Where to buy a ticket into town when you land: the official operators for airports we know, otherwise
the operators the onward routes use (from the journey planner), otherwise a web search. Links only: nothing
is fetched, so no provider learns anything until you tap one."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote_plus

from . import refdata

DATA = Path(__file__).parent / "data" / "airport_tickets.json"


@lru_cache(maxsize=1)
def _known() -> dict[str, list[dict]]:
    raw = json.loads(DATA.read_text(encoding="utf-8"))
    return {k: v for k, v in raw.items() if not k.startswith("_")}


def _search(q: str) -> str:
    return "https://www.google.com/search?q=" + quote_plus(q)


def for_trip(trip: dict, routes: list[dict] | None = None) -> dict | None:
    """{"title", "links": [{name, url, note?}], "source": "known" | "operators" | "search"} for a flight's arrival."""
    if trip.get("kind") != "flight":
        return None
    code = (trip.get("arr_code") or "").upper()
    ap = refdata.airport(code) or {}
    city = trip.get("arr_city") or ap.get("city") or ""
    title = f"Tickets into {city}" if city else "Tickets from the airport"
    known = _known().get(code)
    if known:
        return {"title": title, "links": known, "source": "known"}
    # The operators the onward routes actually use, best route first.
    agencies: list[str] = []
    for r in routes or []:
        for o in (r.get("options") or [])[:2]:
            for lg in o.get("legs") or []:
                a = (lg.get("agency") or "").strip()
                if a and lg.get("mode") != "walk" and a not in agencies:
                    agencies.append(a)
    if agencies:
        links = [{"name": a, "url": _search(f"{a} tickets"), "note": "Search for the operator's own site"}
                 for a in agencies[:3]]
        return {"title": title, "links": links, "source": "operators"}
    airport = ap.get("name") or trip.get("arr_name") or code
    return {"title": title, "source": "search",
            "links": [{"name": f"{airport} to {city or 'the city'}", "url": _search(f"{airport} to {city} centre public transport tickets"),
                       "note": "Web search"}]}
