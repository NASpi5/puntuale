"""Trenitalia ViaggiaTreno (unofficial, no key). Live running data only: there is no history API, so the
app records each run of the trains you track and builds its own history from the day you add a trip.
"""
from __future__ import annotations

import re
from datetime import date, datetime, time

from .. import config, db
from ..util import iso, minutes_between, parse_dt, tz
from .http import NotConfigured, request

PROVIDER = "viaggiatreno"
ROME = "Europe/Rome"


def configured() -> bool:
    return config.ITALIAN_TRAINS_ENABLED


def midnight_ms(day: str) -> int:
    dt = datetime.combine(date.fromisoformat(day), time(0, 0), tzinfo=tz(ROME))
    return int(dt.timestamp() * 1000)


async def _get(path: str):
    if not configured():
        raise NotConfigured(PROVIDER, "ITALIAN_TRAINS_ENABLED=0")
    resp = await request(PROVIDER, "GET", f"{config.VIAGGIATRENO_URL}/{path}", retries=1, headers={"Accept": "*/*"})
    db.add_usage(PROVIDER, 1, 0)
    return resp


async def autocomplete(number: str) -> list[dict]:
    """'2549 - TARANTO - 26/11/26|2549-S11119-1764111600000' -> origin code + day timestamp."""
    resp = await _get(f"cercaNumeroTrenoTrenoAutocomplete/{number}")
    out = []
    for line in resp.text.splitlines():
        if "|" not in line:
            continue
        label, key = line.split("|", 1)
        parts = key.strip().split("-")
        labels = [p.strip() for p in label.split(" - ")]
        out.append({
            "number": parts[0],
            "origin_code": parts[1] if len(parts) > 1 else None,
            "ts": int(parts[2]) if len(parts) > 2 and parts[2].isdigit() else None,
            "origin_name": labels[1] if len(labels) > 1 else "",
            "label": label.strip(),
        })
    return out


async def andamento(origin_code: str, number: str, day: str) -> dict | None:
    resp = await _get(f"andamentoTreno/{origin_code}/{number}/{midnight_ms(day)}")
    if not resp.content.strip():
        return None
    try:
        data = resp.json()
    except ValueError:
        return None
    return data if isinstance(data, dict) and data.get("fermate") is not None else None


def _norm(s: str | None) -> str:
    return re.sub(r"[^A-Z0-9]", "", (s or "").upper())


def stops(data: dict) -> list[dict]:
    out = []
    for f in data.get("fermate") or []:
        out.append({
            "name": (f.get("stazione") or "").title(), "code": f.get("id"),
            "arr": iso(parse_dt(f.get("arrivo_teorico"))), "dep": iso(parse_dt(f.get("partenza_teorica"))),
        })
    return out


def find_stop(data: dict, code: str | None = None, name: str | None = None) -> dict | None:
    fermate = data.get("fermate") or []
    if code:
        for f in fermate:
            if (f.get("id") or "").upper() == code.upper():
                return f
    if name:
        n = _norm(name)
        for f in fermate:
            if _norm(f.get("stazione")) == n:
                return f
        for f in fermate:
            s = _norm(f.get("stazione"))
            if n and (s.startswith(n) or n.startswith(s)):
                return f
    return None


def _cancelled(data: dict, stop: dict | None) -> bool:
    text = " ".join(str(data.get(k) or "") for k in ("subTitle", "compProvvedimento")).lower()
    if data.get("provvedimento") == 1 or "soppress" in text or "cancellat" in text:
        return True
    return bool(stop and stop.get("actualFermataType") == 3)


def parse_run(data: dict, day: str, from_code=None, from_name=None, to_code=None, to_name=None) -> dict:
    dep = find_stop(data, from_code, from_name) or ((data.get("fermate") or [None])[0])
    arr = find_stop(data, to_code, to_name) or ((data.get("fermate") or [None])[-1])
    dep = dep or {}
    arr = arr or {}
    sched_dep = parse_dt(dep.get("partenza_teorica") or dep.get("programmata"))
    act_dep = parse_dt(dep.get("partenzaReale") or (dep.get("effettiva") if dep.get("tipoFermata") == "P" else None))
    sched_arr = parse_dt(arr.get("arrivo_teorico") or arr.get("programmata"))
    act_arr = parse_dt(arr.get("arrivoReale") or (arr.get("effettiva") if arr.get("tipoFermata") == "A" else None))
    dep_delay = minutes_between(act_dep, sched_dep)
    if dep_delay is None and dep.get("ritardoPartenza") not in (None, "") and act_dep:
        dep_delay = float(dep.get("ritardoPartenza"))
    arr_delay = minutes_between(act_arr, sched_arr)
    if arr_delay is None and arr.get("ritardoArrivo") not in (None, "") and act_arr:
        arr_delay = float(arr.get("ritardoArrivo"))
    platform = (dep.get("binarioEffettivoPartenzaDescrizione") or dep.get("binarioProgrammatoPartenzaDescrizione"))
    return {
        "source": PROVIDER,
        "service_date": day,
        "number": str(data.get("numeroTreno") or ""),
        "dep_name": (dep.get("stazione") or "").title(), "arr_name": (arr.get("stazione") or "").title(),
        "dep_code": dep.get("id"), "arr_code": arr.get("id"),
        "sched_dep": iso(sched_dep), "act_dep": iso(act_dep), "sched_arr": iso(sched_arr), "act_arr": iso(act_arr),
        "dep_delay": dep_delay, "arr_delay": arr_delay,
        "delay_now": data.get("ritardo"),
        "platform": (platform or "").strip() or None,
        "platform_changed": bool(dep.get("binarioEffettivoPartenzaDescrizione")) and (
            (dep.get("binarioEffettivoPartenzaDescrizione") or "").strip()
            != (dep.get("binarioProgrammatoPartenzaDescrizione") or "").strip()),
        "cancelled": _cancelled(data, dep) or _cancelled(data, arr),
        "not_departed": bool(data.get("nonPartito")),
        "running": bool(data.get("circolante")),
        "last_seen": data.get("stazioneUltimoRilevamento"),
        "last_seen_at": iso(parse_dt(data.get("oraUltimoRilevamento"))),
        "category": data.get("categoria") or data.get("compNumeroTreno"),
    }


def record(run: dict, key: str) -> bool:
    """Store a finished run (arrived, or cancelled) as an observation."""
    if not (run.get("act_arr") or run.get("cancelled")):
        return False
    db.upsert_observation({**run, "kind": "it_rail", "key": key, "source_id": f"{key}-{run['service_date']}"})
    return True
