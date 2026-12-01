"""Turn what you type (flight number + date, stations + time, train number) into a stored trip."""
from __future__ import annotations

from datetime import date, timedelta

from . import refdata
from .providers import aerodatabox, flightaware, transitous, viaggiatreno
from .providers.http import ProviderError
from .util import iso, local_to_utc, now_utc, parse_dt, tz


def _airport_fields(prefix: str, code: str | None, override: dict | None = None) -> dict:
    a = refdata.airport(code) or {}
    o = override or {}
    return {
        f"{prefix}_code": (o.get("iata") or a.get("iata") or code or "").upper() or None,
        f"{prefix}_name": o.get("name") or a.get("name"),
        f"{prefix}_city": o.get("city") or a.get("city"),
        f"{prefix}_country": o.get("country") or a.get("country"),
        f"{prefix}_lat": o.get("lat") if o.get("lat") is not None else a.get("lat"),
        f"{prefix}_lon": o.get("lon") if o.get("lon") is not None else a.get("lon"),
        f"{prefix}_tz": o.get("tz") or a.get("tz"),
    }


async def lookup_flight(number: str, day: str) -> dict:
    key = refdata.flight_key(number)
    if not key:
        return {"candidates": [], "error": "That doesn't look like a flight number (e.g. FR8346, BA2490)."}
    errors: list[str] = []
    candidates: list[dict] = []
    if aerodatabox.configured():
        try:
            for s in await aerodatabox.flight_status(key, day):
                if not s["dep"]["sched"]:
                    continue
                candidates.append({
                    "kind": "flight", "code": key, "airline_icao": s.get("airline_icao"), "operator": s.get("airline_name"),
                    **_airport_fields("dep", s["dep"]["iata"] or s["dep"]["icao"], s["dep"]),
                    **_airport_fields("arr", s["arr"]["iata"] or s["arr"]["icao"], s["arr"]),
                    "sched_dep": s["dep"]["sched"], "sched_arr": s["arr"]["sched"], "local_date": day,
                    "source": "aerodatabox",
                })
        except ProviderError as exc:
            errors.append(f"AeroDataBox: {exc.message}")
    d = date.fromisoformat(day)
    today = now_utc().date()
    if not candidates and flightaware.configured() and today - timedelta(days=9) <= d <= today + timedelta(days=2):
        try:
            ident = refdata.flightaware_ident(key)
            found = await flightaware.flights(ident, start=local_to_utc(day, "00:00", "UTC") - timedelta(hours=14),
                                              end=local_to_utc(day, "23:59", "UTC") + timedelta(hours=14))
            for f in found:
                n = flightaware.normalize(f)
                if n["service_date"] != day:
                    continue
                candidates.append({
                    "kind": "flight", "code": key, "airline_icao": n.get("operator_icao"), "operator": None,
                    **_airport_fields("dep", n["dep_code"]), **_airport_fields("arr", n["arr_code"]),
                    "sched_dep": n["sched_dep"], "sched_arr": n["sched_arr"], "local_date": day, "source": "flightaware",
                })
        except ProviderError as exc:
            errors.append(f"FlightAware: {exc.message}")
    elif not candidates and flightaware.configured():
        errors.append("FlightAware only sees ~2 days ahead; enter the route manually or add an AeroDataBox key.")
    if not aerodatabox.configured() and not flightaware.configured():
        errors.append("No flight data key configured, so enter the route manually.")
    return {"candidates": candidates, "error": "; ".join(errors) or (None if candidates else "Flight not found on that date.")}


def manual_flight(number: str, day: str, dep: str, arr: str, dep_time: str, arr_time: str | None) -> dict:
    key = refdata.flight_key(number) or (number or "").upper().replace(" ", "")
    da, aa = refdata.airport(dep), refdata.airport(arr)
    if not da or not aa:
        raise ValueError("Unknown airport code: use IATA codes like STN, BRI, LHR.")
    sched_dep = local_to_utc(day, dep_time, da["tz"])
    sched_arr = None
    if arr_time:
        sched_arr = local_to_utc(day, arr_time, aa["tz"])
        if sched_arr < sched_dep:
            sched_arr += timedelta(days=1)
    parts = refdata.split_flight_number(key)
    return {
        "kind": "flight", "code": key, "airline_icao": refdata.airlines().get(parts[0]) if parts else None,
        **_airport_fields("dep", dep), **_airport_fields("arr", arr),
        "sched_dep": iso(sched_dep), "sched_arr": iso(sched_arr), "local_date": day,
    }


def uk_train(dep_crs: str, arr_crs: str, day: str, dep_time: str, arr_time: str | None) -> dict:
    a, b = refdata.station(dep_crs), refdata.station(arr_crs)
    if not a or not b:
        raise ValueError("Unknown station: pick it from the list (3-letter CRS codes like LST, SSD).")
    sched_dep = local_to_utc(day, dep_time, "Europe/London")
    sched_arr = None
    if arr_time:
        sched_arr = local_to_utc(day, arr_time, "Europe/London")
        if sched_arr < sched_dep:
            sched_arr += timedelta(days=1)
    return {
        "kind": "uk_rail", "code": None,
        "dep_code": a["crs"], "dep_name": a["name"], "dep_city": None, "dep_country": "GB",
        "dep_lat": a["lat"], "dep_lon": a["lon"], "dep_tz": "Europe/London",
        "arr_code": b["crs"], "arr_name": b["name"], "arr_city": None, "arr_country": "GB",
        "arr_lat": b["lat"], "arr_lon": b["lon"], "arr_tz": "Europe/London",
        "sched_dep": iso(sched_dep), "sched_arr": iso(sched_arr), "local_date": day,
    }


async def lookup_it_train(number: str, day: str) -> dict:
    """Find the train's origin (and its stops, if it runs today) so you can pick where you get on and off."""
    number = "".join(ch for ch in (number or "") if ch.isdigit())
    if not number:
        return {"candidates": [], "error": "Enter the train number (e.g. 9580)."}
    try:
        origins = await viaggiatreno.autocomplete(number)
    except ProviderError as exc:
        return {"candidates": [], "error": f"ViaggiaTreno: {exc.message}"}
    out = []
    today = now_utc().astimezone(tz("Europe/Rome")).date().isoformat()
    for o in origins[:4]:
        stops = []
        if o.get("origin_code"):
            try:
                data = await viaggiatreno.andamento(o["origin_code"], number, today)
                if data:
                    stops = viaggiatreno.stops(data)
            except ProviderError:
                pass
        out.append({**o, "stops": stops, "day": day})
    err = None if out else "Train not found. Check the number on your ticket."
    if out and not any(c["stops"] for c in out):
        err = "Found the train, but it isn't running today so its stops aren't available: type your stations."
    return {"candidates": out, "error": err}


async def it_train(number: str, day: str, origin_code: str, origin_name: str, dep_name: str, arr_name: str,
                   dep_time: str, arr_time: str | None, dep_code: str | None = None, arr_code: str | None = None) -> dict:
    sched_dep = local_to_utc(day, dep_time, "Europe/Rome")
    sched_arr = None
    if arr_time:
        sched_arr = local_to_utc(day, arr_time, "Europe/Rome")
        if sched_arr < sched_dep:
            sched_arr += timedelta(days=1)
    trip = {
        "kind": "it_rail", "code": "".join(ch for ch in number if ch.isdigit()),
        "vt_origin_code": origin_code, "vt_origin_name": origin_name,
        "dep_code": dep_code, "dep_name": dep_name.title(), "dep_city": None, "dep_country": "IT", "dep_tz": "Europe/Rome",
        "arr_code": arr_code, "arr_name": arr_name.title(), "arr_city": None, "arr_country": "IT", "arr_tz": "Europe/Rome",
        "dep_lat": None, "dep_lon": None, "arr_lat": None, "arr_lon": None,
        "sched_dep": iso(sched_dep), "sched_arr": iso(sched_arr), "local_date": day,
    }
    # Station coordinates for routing (ViaggiaTreno has none): ask Transitous, biased to Italy.
    if transitous.configured():
        for prefix, name in (("dep", dep_name), ("arr", arr_name)):
            try:
                hits = await transitous.geocode(f"{name}", near=(41.9, 12.5), place_type="STOP", limit=3)
            except ProviderError:
                hits = []
            hit = next((h for h in hits if h.get("country") in (None, "IT")), None)
            if hit:
                trip[f"{prefix}_lat"], trip[f"{prefix}_lon"] = hit["lat"], hit["lon"]
    return trip


def default_checklist(kind: str, settings: dict) -> list[dict]:
    items = settings["checklist_flight"] if kind == "flight" else settings["checklist_train"]
    return [{"text": t, "done": False} for t in items]


def check_times(trip: dict) -> None:
    if not parse_dt(trip.get("sched_dep")):
        raise ValueError("Departure time missing.")
