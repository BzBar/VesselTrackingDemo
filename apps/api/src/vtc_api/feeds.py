"""Demo AIS feed (T-110), ported from legacy/server.ts `/api/feeds/demo-ais`.

Dev only: 404 unless FEATURE_SIMULATOR is on (profiles refuse it in production). Answers in the
source-test shape so the web maps both the same way. The worker `simulator` adapter (T-202)
replaces it; the web still calls it until T-306, which removes this endpoint.
"""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from starlette.exceptions import HTTPException
from vtc_domain.models import NormalizedTrack

from vtc_api.auth import CurrentUser
from vtc_api.rbac import Permission, require
from vtc_api.sources import SourceTestResult

router = APIRouter(prefix="/feeds", tags=["feeds"])
Viewer = Annotated[CurrentUser, Depends(require(Permission.MAP_VIEW))]
SOURCE_ID = "ais-demo"
# identifier, callsign, name, lat, lon, speed kts, heading deg, destination (legacy values)
VESSELS = [
    ("567901100", "HSZ110", "MV Rayong Tender", 11.82, 101.44, 13.1, 185, "BENCHAMAS FPSO"),
    ("567902200", "HSZ220", "MT Songkhla Carrier", 7.56, 101.18, 11.4, 62, "ARTHIT FIELD"),
    ("567903300", "HSZ330", "AHTS Samui Force", 9.48, 100.74, 10.2, 112, "ERAWAN CPP"),
]


def demo_ais() -> list[NormalizedTrack]:
    ts = datetime.now(UTC)
    return [
        NormalizedTrack(
            source_id=SOURCE_ID,
            domain="vessel",
            identifier=mmsi,
            ts=ts,
            lat=lat,
            lon=lon,
            speed_kts=speed,
            heading_deg=heading,
            altitude_ft=0,
            callsign=callsign,
            name=name,
            destination=destination,
        )
        for mmsi, callsign, name, lat, lon, speed, heading, destination in VESSELS
    ]


@router.get("/demo-ais")
async def demo_ais_feed(request: Request, _: Viewer) -> SourceTestResult:
    if not request.app.state.settings.feature_simulator:
        raise HTTPException(404, "Not Found")
    tracks = demo_ais()
    return SourceTestResult(adapterType="ais_demo", count=len(tracks), sample=tracks)
