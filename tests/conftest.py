"""Test setup: temp data dir, fake keys, and a mock HTTP layer that imitates every provider."""
import json
import os
import re
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote, unquote

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.update({
    "DATA_DIR": tempfile.mkdtemp(prefix="puntuale-test-"),
    "SCHEDULER_ENABLED": "0",
    "PUBLIC_URL": "https://server.example.ts.net:10017",
    "NTFY_URL": "http://ntfy.test",
    "NTFY_TOKEN": "tk_test",
    "NTFY_TOPIC": "travel",
    "FLIGHTAWARE_API_KEY": "fa-test",
    "AERODATABOX_API_KEY": "adb-test",
    "HSP_API_KEY": "hsp-test",
    "LDB_API_KEY": "ldb-test",
    "TRANSITOUS_CONTACT": "https://github.com/example/puntuale",
})

import httpx  # noqa: E402
import pytest  # noqa: E402

UTC = timezone.utc


class Mock:
    def __init__(self):
        self.calls: list[httpx.Request] = []
        self.ntfy: list[dict] = []
        self.flight_day_offset = 0
        self.hsp_fail = False
        self.tfl_offset_days = 0

    # --- fixtures -------------------------------------------------------
    def fa_flights(self, ident):
        now = datetime.now(UTC).replace(hour=6, minute=25, second=0, microsecond=0)
        delays = [5, 0, 20, 45, -3, 12, 0, 70, 8, None]  # None = cancelled
        flights = []
        for i, d in enumerate(delays, start=1):
            sd = now - timedelta(days=i)
            si = sd + timedelta(hours=2, minutes=40)
            f = {
                "ident": "RYR8346", "ident_icao": "RYR8346", "ident_iata": "FR8346",
                "fa_flight_id": f"RYR8346-{int(sd.timestamp())}-schedule-0001", "operator": "RYR", "operator_icao": "RYR",
                "origin": {"code": "EGSS", "code_icao": "EGSS", "code_iata": "STN", "timezone": "Europe/London", "name": "London Stansted", "city": "London"},
                "destination": {"code": "LIBD", "code_icao": "LIBD", "code_iata": "BRI", "timezone": "Europe/Rome", "name": "Bari Karol Wojtyla", "city": "Bari"},
                "scheduled_out": sd.isoformat().replace("+00:00", "Z"), "scheduled_in": si.isoformat().replace("+00:00", "Z"),
                "scheduled_off": (sd + timedelta(minutes=15)).isoformat().replace("+00:00", "Z"),
                "cancelled": d is None, "diverted": False, "status": "Cancelled" if d is None else "Arrived / Gate Arrival",
                "gate_origin": "45", "terminal_origin": None, "gate_destination": None, "terminal_destination": None,
                "baggage_claim": "3",
            }
            if d is not None:
                f.update({
                    "actual_out": (sd + timedelta(minutes=d)).isoformat().replace("+00:00", "Z"),
                    "actual_off": (sd + timedelta(minutes=d + 14)).isoformat().replace("+00:00", "Z"),
                    "actual_in": (si + timedelta(minutes=d - 2)).isoformat().replace("+00:00", "Z"),
                    "departure_delay": d * 60, "arrival_delay": (d - 2) * 60,
                })
            flights.append(f)
        # today's/upcoming instance (for live tests)
        up = datetime.now(UTC).replace(second=0, microsecond=0) + timedelta(hours=2 + self.flight_day_offset)
        flights.append({
            "ident": "RYR8346", "ident_iata": "FR8346", "fa_flight_id": "RYR8346-upcoming", "operator_icao": "RYR",
            "origin": {"code_iata": "STN", "timezone": "Europe/London", "name": "London Stansted", "city": "London"},
            "destination": {"code_iata": "BRI", "timezone": "Europe/Rome", "name": "Bari", "city": "Bari"},
            "scheduled_out": up.isoformat().replace("+00:00", "Z"),
            "estimated_out": (up + timedelta(minutes=35)).isoformat().replace("+00:00", "Z"),
            "scheduled_in": (up + timedelta(hours=2, minutes=40)).isoformat().replace("+00:00", "Z"),
            "estimated_in": (up + timedelta(hours=3, minutes=10)).isoformat().replace("+00:00", "Z"),
            "departure_delay": 35 * 60, "arrival_delay": 30 * 60, "cancelled": False, "diverted": False,
            "status": "Scheduled / Delayed", "gate_origin": "47", "terminal_origin": None,
        })
        return {"flights": flights, "links": None, "num_pages": 1}

    def adb_status(self, number, date):
        return [{
            "departure": {"airport": {"icao": "EGSS", "iata": "STN", "name": "London Stansted", "shortName": "Stansted",
                                      "municipalityName": "London", "location": {"lat": 51.885, "lon": 0.235},
                                      "countryCode": "GB", "timeZone": "Europe/London"},
                          "scheduledTime": {"utc": f"{date} 06:25Z", "local": f"{date} 06:25+00:00"}, "terminal": "1",
                          "quality": ["Basic"]},
            "arrival": {"airport": {"icao": "LIBD", "iata": "BRI", "name": "Bari Karol Wojtyla", "shortName": "Bari",
                                    "municipalityName": "Bari", "location": {"lat": 41.1389, "lon": 16.7606},
                                    "countryCode": "IT", "timeZone": "Europe/Rome"},
                        "scheduledTime": {"utc": f"{date} 09:05Z", "local": f"{date} 10:05+01:00"}, "quality": ["Basic"]},
            "number": "FR 8346", "status": "Expected", "codeshareStatus": "IsOperator",
            "airline": {"name": "Ryanair", "iata": "FR", "icao": "RYR"},
        }]

    def adb_delays(self):
        pct = [-6, -4, -3, -2, -1, 0, 1, 2, 4, 6, 8, 10, 12, 14, 18, 24, 31, 40, 70]
        def ts(m):
            sign = "-" if m < 0 else ""
            m = abs(m)
            return f"{sign}{m // 60:02d}:{m % 60:02d}:00"
        entry = lambda icao: {
            "airportIcao": icao, "class": "Flight", "scheduledHourUtc": None, "medianDelay": "00:06:00",
            "delayPercentiles": [{"percentile": (i + 1) * 5, "delay": ts(v)} for i, v in enumerate(pct)],
            "numConsideredFlights": 180,
            "numFlightsDelayedBrackets": [{"delayedFrom": None, "delayedTo": "00:15:00", "num": 135, "percentage": 75.0},
                                          {"delayedFrom": "00:15:00", "delayedTo": None, "num": 45, "percentage": 25.0}],
            "fromUtc": "2026-05-26T00:00:00Z", "toUtc": "2026-11-25T00:00:00Z",
        }
        return {"number": "FR 8346", "origins": [entry("EGSS")], "destinations": [entry("LIBD")]}

    def hsp_metrics(self):
        return {"header": {"from_location": "LST", "to_location": "SSD"}, "Services": [
            {"serviceAttributesMetrics": {"origin_location": "LST", "destination_location": "SSD", "gbtt_ptd": "0440",
                                          "gbtt_pta": "0527", "toc_code": "LE", "matched_services": "20",
                                          "rids": ["202611038012345", "202611048012345", "202611058012345"]},
             "Metrics": [{"tolerance_value": "0", "num_not_tolerance": "11", "num_tolerance": "9", "percent_tolerance": "45", "global_tolerance": True},
                         {"tolerance_value": "1", "num_not_tolerance": "8", "num_tolerance": "12", "percent_tolerance": "60", "global_tolerance": False},
                         {"tolerance_value": "5", "num_not_tolerance": "3", "num_tolerance": "17", "percent_tolerance": "85", "global_tolerance": False},
                         {"tolerance_value": "15", "num_not_tolerance": "1", "num_tolerance": "19", "percent_tolerance": "95", "global_tolerance": False}]},
            {"serviceAttributesMetrics": {"origin_location": "LST", "destination_location": "SSD", "gbtt_ptd": "0441",
                                          "gbtt_pta": "0530", "toc_code": "LE", "matched_services": "5", "rids": ["X"]},
             "Metrics": []},
        ]}

    def hsp_details(self, rid):
        day = f"{rid[:4]}-{rid[4:6]}-{rid[6:8]}"
        ta = {"202611038012345": "0533", "202611048012345": "0527", "202611058012345": ""}[rid]
        return {"serviceAttributesDetails": {"date_of_service": day, "toc_code": "LE", "rid": rid, "locations": [
            {"location": "LST", "gbtt_ptd": "0440", "gbtt_pta": "", "actual_td": "0441", "actual_ta": "", "late_canc_reason": ""},
            {"location": "TOM", "gbtt_ptd": "0452", "gbtt_pta": "0451", "actual_td": "0454", "actual_ta": "0453", "late_canc_reason": ""},
            {"location": "SSD", "gbtt_ptd": "", "gbtt_pta": "0527", "actual_td": "", "actual_ta": ta, "late_canc_reason": "IA" if ta != "0527" else ""},
        ]}}

    def ldb_board(self):
        return {"locationName": "London Liverpool Street", "crs": "LST", "trainServices": [
            {"std": "04:40", "etd": "04:52", "platform": "5", "operator": "Stansted Express", "isCancelled": False,
             "delayReason": "This train has been delayed by a signalling problem",
             "destination": [{"locationName": "Stansted Airport", "crs": "SSD"}],
             "subsequentCallingPoints": [{"callingPoint": [
                 {"locationName": "Tottenham Hale", "crs": "TOM", "st": "04:52", "et": "05:04"},
                 {"locationName": "Stansted Airport", "crs": "SSD", "st": "05:27", "et": "05:39"}]}]}]}

    def vt_andamento(self, ts):
        base = int(ts) + (7 * 60 + 5) * 60_000
        m = 60_000
        return {"numeroTreno": 2549, "origine": "BARI CENTRALE", "destinazione": "TARANTO", "ritardo": 7, "provvedimento": 0,
                "subTitle": "", "nonPartito": False, "circolante": False, "stazioneUltimoRilevamento": "TARANTO",
                "oraUltimoRilevamento": base + 90 * m,
                "fermate": [
                    {"stazione": "BARI CENTRALE", "id": "S11119", "tipoFermata": "P", "programmata": base, "effettiva": base + 2 * m,
                     "partenza_teorica": base, "partenzaReale": base + 2 * m, "ritardoPartenza": 2,
                     "binarioProgrammatoPartenzaDescrizione": "3", "binarioEffettivoPartenzaDescrizione": "4", "actualFermataType": 1},
                    {"stazione": "GIOIA DEL COLLE", "id": "S11121", "tipoFermata": "F", "programmata": base + 40 * m,
                     "arrivo_teorico": base + 40 * m, "arrivoReale": base + 45 * m, "partenza_teorica": base + 41 * m,
                     "partenzaReale": base + 46 * m, "actualFermataType": 1},
                    {"stazione": "TARANTO", "id": "S11126", "tipoFermata": "A", "programmata": base + 80 * m, "effettiva": base + 87 * m,
                     "arrivo_teorico": base + 80 * m, "arrivoReale": base + 87 * m, "ritardoArrivo": 7, "actualFermataType": 1},
                ]}

    def tfl(self, request=None):
        # Imitate the planner: arrive 13 min before an "Arriving" time, or leave 5 min after a "Departing" one.
        q = request.url.params if request is not None else {}
        when = datetime.strptime(q.get("date", "20261203") + q.get("time", "0425"), "%Y%m%d%H%M")
        when += timedelta(days=self.tfl_offset_days)
        if q.get("timeIs") == "Arriving":
            end = when - timedelta(minutes=13)
            start = end - timedelta(minutes=52)
        else:
            start = when + timedelta(minutes=5)
            end = start + timedelta(minutes=52)
        return {"journeys": [
            {"startDateTime": start.strftime("%Y-%m-%dT%H:%M:%S"), "duration": 52, "arrivalDateTime": end.strftime("%Y-%m-%dT%H:%M:%S"),
             "legs": [
                 {"duration": 8, "instruction": {"summary": "Walk to Tottenham Court Road"}, "mode": {"id": "walking", "name": "walking"},
                  "departurePoint": {"commonName": "Home"}, "arrivalPoint": {"commonName": "Tottenham Court Road"}, "routeOptions": [{"name": ""}]},
                 {"duration": 4, "instruction": {"summary": "Central line to Liverpool Street"}, "mode": {"id": "tube", "name": "tube"},
                  "routeOptions": [{"name": "Central"}], "departurePoint": {"commonName": "Tottenham Court Road"}, "arrivalPoint": {"commonName": "Liverpool Street"}},
                 {"duration": 40, "instruction": {"summary": "Stansted Express to Stansted Airport"}, "mode": {"id": "national-rail"},
                  "routeOptions": [{"name": "Stansted Express"}], "departurePoint": {"commonName": "Liverpool Street"},
                  "arrivalPoint": {"commonName": "Stansted Airport"}}],
             "fare": {"totalCost": 2140}},
        ]}

    def transitous_plan(self):
        return {"requestParameters": {}, "debugOutput": {}, "from": {}, "to": {}, "direct": [], "previousPageCursor": "", "nextPageCursor": "",
                "itineraries": [{"duration": 3600, "startTime": "2026-12-03T09:30:00Z", "endTime": "2026-12-03T10:30:00Z", "transfers": 0, "id": "1",
                                 "legs": [{"mode": "WALK", "duration": 300, "from": {"name": "Airport"}, "to": {"name": "Bari Aeroporto"}},
                                          {"mode": "REGIONAL_RAIL", "duration": 1200, "displayName": "FM2", "headsign": "Bari Centrale",
                                           "from": {"name": "Bari Aeroporto"}, "to": {"name": "Bari Centrale"}, "agencyName": "Ferrotramviaria"},
                                          {"mode": "WALK", "duration": 20, "from": {"name": "x"}, "to": {"name": "y"}},
                                          {"mode": "WALK", "duration": 240, "from": {"name": "Bari Centrale"}, "to": {"name": "Centre"}}]}]}

    # --- Wikimedia (destination photos) ----------------------------------
    WIKI_FILES = {"Q1214": "Bari lungomare.jpg", "Q84": "London skyline.jpg", "Q8977": "Stansted terminal.jpg"}

    def wiki_summary(self, lang, title):
        if title == "Bari":
            return {"type": "standard", "title": "Bari", "lang": lang, "coordinates": {"lat": 41.125, "lon": 16.866},
                    "wikibase_item": "Q1214",
                    "originalimage": {"source": "https://upload.wikimedia.org/wikipedia/commons/a/ab/Bari_collage.jpg"}}
        if title == "London":
            return {"type": "standard", "title": "London", "lang": lang, "coordinates": {"lat": 51.507, "lon": -0.1275},
                    "wikibase_item": "Q84"}
        return None

    def wiki_geosearch(self):
        return [({"pageid": 1, "title": "Stansted Airport railway station", "dist": 40.0}, "Railway station in Essex, England", "Q1"),
                ({"pageid": 2, "title": "London Stansted Airport", "dist": 300.0}, "Airport in Essex, England", "Q8977"),
                ({"pageid": 3, "title": "Takeley", "dist": 2100.0}, "Village in Essex, England", "Q2000")]

    def wikimedia_image(self, url):
        return b"\xff\xd8\xff\xe0" + b"\x00" * 64

    def wikimedia(self, host, path, q):
        if host.endswith(".wikipedia.org"):
            m = re.match(r"^/api/rest_v1/page/summary/(.+)$", path)
            if m:
                s = self.wiki_summary(host.split(".")[0], unquote(m.group(1)).replace("_", " "))
                return httpx.Response(200, json=s) if s else httpx.Response(404, json={"type": "not_found"})
            if q.get("list") == "geosearch":
                return httpx.Response(200, json={"query": {"geosearch": [h for h, _, _ in self.wiki_geosearch()]}})
            if q.get("prop") == "description|pageprops":
                return httpx.Response(200, json={"query": {"pages": [
                    {"pageid": h["pageid"], "title": h["title"], "description": d, "pageprops": {"wikibase_item": qid}}
                    for h, d, qid in self.wiki_geosearch()]}})
        if host == "www.wikidata.org":
            f = self.WIKI_FILES.get(q.get("entity"))
            return httpx.Response(200, json={"claims": {"P18": [{"mainsnak": {"datavalue": {"value": f, "type": "string"}}}]} if f else {}})
        if host == "commons.wikimedia.org":
            name = q.get("titles", "").removeprefix("File:")
            enc = quote(name.replace(" ", "_"))
            return httpx.Response(200, json={"query": {"pages": [{"title": f"File:{name}", "imageinfo": [{
                "thumburl": f"https://upload.wikimedia.org/wikipedia/commons/thumb/x/xy/{enc}/1280px-{enc}",
                "descriptionurl": f"https://commons.wikimedia.org/wiki/File:{enc}", "mime": "image/jpeg",
                "extmetadata": {"Artist": {"value": "<a href=\"//commons.wikimedia.org/wiki/User:Jane\">Jane Doe</a>"},
                                "LicenseShortName": {"value": "CC BY-SA 4.0"},
                                "LicenseUrl": {"value": "https://creativecommons.org/licenses/by-sa/4.0"}}}]}]}})
        if host == "upload.wikimedia.org":
            return httpx.Response(200, content=self.wikimedia_image(path), headers={"Content-Type": "image/jpeg"})
        return None

    # --- router ---------------------------------------------------------
    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        host, path = request.url.host, request.url.path
        if host == "aeroapi.flightaware.com":
            assert request.headers.get("x-apikey") == "fa-test"
            if path.endswith("/position"):
                return httpx.Response(200, json={"fa_flight_id": path.split("/")[-2], "last_position": {
                    "latitude": 46.2, "longitude": 8.9, "altitude": 370, "groundspeed": 452, "heading": 138,
                    "timestamp": "2026-12-03T10:00:00Z", "update_type": "A"}})
            return httpx.Response(200, json=self.fa_flights(path.rsplit("/", 1)[-1]))
        if host == "aerodatabox.p.rapidapi.com":
            assert request.headers.get("X-RapidAPI-Key") == "adb-test"
            if path.endswith("/delays"):
                return httpx.Response(200, json=self.adb_delays())
            m = re.match(r"^/flights/number/([A-Z0-9]+)/(\d{4}-\d{2}-\d{2})$", path)
            if m:
                return httpx.Response(200, json=self.adb_status(m.group(1), m.group(2)))
        if host == "api1.raildata.org.uk":
            if path.endswith("/serviceMetrics"):
                assert request.headers.get("x-apikey") == "hsp-test"
                if self.hsp_fail:
                    return httpx.Response(504, text="Gateway Timeout")
                return httpx.Response(200, json=self.hsp_metrics())
            if path.endswith("/serviceDetails"):
                return httpx.Response(200, json=self.hsp_details(json.loads(request.content)["rid"]))
            if "/GetDepBoardWithDetails/" in path:
                assert request.headers.get("x-apikey") == "ldb-test"
                return httpx.Response(200, json=self.ldb_board())
        if host == "www.viaggiatreno.it":
            if "cercaNumeroTrenoTrenoAutocomplete" in path:
                return httpx.Response(200, text="2549 - BARI CENTRALE - 26/11/26|2549-S11119-1764111600000\n")
            m = re.search(r"andamentoTreno/(S\d+)/(\d+)/(\d+)$", path)
            if m:
                return httpx.Response(200, json=self.vt_andamento(m.group(3)))
        if host == "api.tfl.gov.uk":
            return httpx.Response(200, json=self.tfl(request))
        if host == "api.transitous.org":
            assert "puntuale" in request.headers.get("User-Agent", "").lower()
            if path == "/api/v7/plan":
                return httpx.Response(404, text="not found")
            if path == "/api/v6/plan":
                return httpx.Response(200, json=self.transitous_plan())
            if path == "/api/v1/geocode":
                return httpx.Response(200, json=[{"type": "PLACE", "name": "Bari", "id": "x", "lat": 41.1171, "lon": 16.8719,
                                                  "tokens": [], "areas": [{"name": "Puglia"}], "score": 1, "country": "IT"}])
        if "wiki" in host:
            res = self.wikimedia(host, path, request.url.params)
            if res is not None:
                return res
        if host == "ntfy.test":
            assert request.headers.get("Authorization") == "Bearer tk_test"
            self.ntfy.append(json.loads(request.content))
            return httpx.Response(200, json={"id": "abc"})
        if host == "api.postcodes.io":
            return httpx.Response(200, json={"result": {"postcode": "WC1B 3DG", "latitude": 51.5194, "longitude": -0.1270, "admin_district": "Camden"}})
        return httpx.Response(599, text=f"unmocked {request.method} {request.url}")


@pytest.fixture()
def mock():
    from app.providers import http as h
    m = Mock()
    h._client = httpx.AsyncClient(transport=httpx.MockTransport(m.handler), headers={"User-Agent": "Puntuale/test (+https://github.com/example/puntuale)"})
    from app.providers import hsp, transitous
    hsp.MIN_INTERVAL_S = 0
    hsp._lock = None
    transitous._plan_version[0] = None
    yield m
    h._client = None


@pytest.fixture()
def client(mock):
    from fastapi.testclient import TestClient
    from app import db
    from app.main import app
    with TestClient(app) as c:
        for t in ("reminders", "live", "trips", "places", "observations", "cache", "settings", "usage"):
            db.execute(f"DELETE FROM {t}")
        yield c
