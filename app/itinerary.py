"""A booking's legs read together: the leg you connect from or to, and the mistakes the legs give away (a
connection saved on the wrong day, a booking reference typed where the flight number goes), each with the fix.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta

from . import refdata
from .util import parse_dt, tz

MIN_CONNECT = timedelta(minutes=30)
MAX_CONNECT = timedelta(hours=24)


def booking_key(ref: str | None) -> str:
    return "".join((ref or "").split()).upper()


def legs_of(trip: dict, trips: list[dict]) -> list[dict]:
    """Every trip on the same booking, this one included."""
    ref = booking_key(trip.get("booking_ref"))
    if not ref:
        return [trip]
    return [t for t in trips if booking_key(t.get("booking_ref")) == ref]


def _end(t: dict, side: str) -> str:
    code = (t.get(f"{side}_code") or "").upper()
    if t.get("kind") == "flight" and code:
        return code
    return re.sub(r"[^a-z0-9]+", " ", (t.get(f"{side}_name") or "").lower()).strip()


def _label(t: dict) -> str:
    return t.get("code") or f"{t.get('dep_code') or t.get('dep_name')} to {t.get('arr_code') or t.get('arr_name')}"


def _day(dt: datetime, zone: str | None) -> str:
    return dt.astimezone(tz(zone)).strftime("%a %-d %b")


def _hhmm(dt: datetime, zone: str | None) -> str:
    return dt.astimezone(tz(zone)).strftime("%H:%M")


def _brief(t: dict, minutes: float) -> dict:
    keep = ("id", "kind", "code", "dep_code", "dep_name", "arr_code", "arr_name", "arr_city", "sched_dep", "sched_arr",
            "dep_tz", "arr_tz")
    return {**{k: t.get(k) for k in keep}, "minutes": round(minutes)}


def connections(trip: dict, legs: list[dict]) -> dict:
    """The leg you arrive on just before this one, and the one you leave on just after it: same booking, same
    airport or station, within a day."""
    dep, arr = parse_dt(trip["sched_dep"]), parse_dt(trip.get("sched_arr"))
    before = after = None
    for o in legs:
        if o["id"] == trip["id"]:
            continue
        o_dep, o_arr = parse_dt(o["sched_dep"]), parse_dt(o.get("sched_arr"))
        if o_arr and _end(o, "arr") == _end(trip, "dep") and timedelta(0) < dep - o_arr <= MAX_CONNECT:
            if before is None or o_arr > parse_dt(before["sched_arr"]):
                before = o
        if arr and o_dep and _end(o, "dep") == _end(trip, "arr") and timedelta(0) < o_dep - arr <= MAX_CONNECT:
            if after is None or o_dep < parse_dt(after["sched_dep"]):
                after = o
    return {
        "before": _brief(before, (dep - parse_dt(before["sched_arr"])).total_seconds() / 60) if before else None,
        "after": _brief(after, (parse_dt(after["sched_dep"]) - arr).total_seconds() / 60) if after else None,
    }


def _connection_day(leaves: datetime, lands: datetime, zone: str | None):
    """The day a leg would be on if it were the connection: same clock time, 30 min to 24 h after landing."""
    clock = leaves.astimezone(tz(zone)).time()
    base = lands.astimezone(tz(zone)).date()
    for add in (0, 1):
        when = datetime.combine(base + timedelta(days=add), clock, tzinfo=tz(zone))
        if MIN_CONNECT <= when - lands <= MAX_CONNECT:
            return when.date()
    return None


def issues(legs: list[dict]) -> list[dict]:
    if len(legs) < 2:
        return []
    out = []
    flights = sorted((t for t in legs if t["kind"] == "flight"), key=lambda t: t["sched_dep"])
    numbered = [t for t in flights if refdata.flight_key(t.get("code") or "")]
    for t in flights:
        if refdata.flight_key(t.get("code") or "") or not numbered:
            continue
        code = t.get("code") or "This entry"
        names = ", ".join(dict.fromkeys(n["code"] for n in numbered))
        out.append({"kind": "not_a_flight", "trip_id": t["id"],
                    "text": f"“{code}” ({_day(parse_dt(t['sched_dep']), t.get('dep_tz'))}) isn't a flight number. It looks "
                            f"like the booking reference typed as a flight, and this booking's flights are already here: {names}.",
                    "action": {"label": f"Delete the {code} entry", "method": "DELETE", "trip_id": t["id"]}})
    for y in legs:
        y_dep, zone = parse_dt(y["sched_dep"]), y.get("dep_tz")
        for x in legs:
            if x["id"] == y["id"] or not x.get("sched_arr") or _end(x, "arr") != _end(y, "dep"):
                continue
            x_arr = parse_dt(x["sched_arr"])
            if y_dep >= x_arr:
                continue  # leaves after x gets there: a connection, or a later part of the trip
            day = _connection_day(y_dep, x_arr, zone)
            if not day:
                continue
            new = datetime.combine(day, y_dep.astimezone(tz(zone)).time(), tzinfo=tz(zone))
            where = y.get("dep_name") or y.get("dep_code")
            out.append({"kind": "connection_day", "trip_id": y["id"], "date": day.isoformat(),
                        "text": f"{_label(y)} is saved for {_day(y_dep, zone)}, but {_label(x)} only gets to {where} on "
                                f"{_day(x_arr, zone)} at {_hhmm(x_arr, zone)}. As your connection, {_label(y)} would be on "
                                f"{_day(new, zone)} at {_hhmm(new, zone)}.",
                        "action": {"label": f"Move {_label(y)} to {_day(new, zone)}", "method": "PUT", "trip_id": y["id"],
                                   "body": {"date": day.isoformat()}}})
            break
    return out


def booking_hint(number: str, trips: list[dict]) -> str | None:
    """What to say when a booking reference is typed where the flight number goes."""
    key = booking_key(number)
    if not key:
        return None
    mine = sorted((t for t in trips if booking_key(t.get("booking_ref")) == key and t["kind"] == "flight"
                   and refdata.flight_key(t.get("code") or "")), key=lambda t: t["sched_dep"])
    if mine:
        names = ", ".join(dict.fromkeys(t["code"] for t in mine))
        return (f"{key} is your booking reference, and its flights are already in your trips ({names}). "
                "Add any other flight by its own number, with the booking reference in Booking ref.")
    if re.fullmatch(r"[A-Z0-9]{5,7}", key) and not refdata.flight_key(key):
        return ("That looks like a booking reference. Each flight on it has its own number (like FR8346, on the booking "
                "email): add them one by one with the reference in Booking ref, or paste the booking email.")
    return None
