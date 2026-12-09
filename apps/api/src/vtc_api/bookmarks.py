"""Map extent bookmarks (SPEC §5.7, §6.2; T-109): personal (owner only) and shared (owner NULL).

Everyone with bookmarks:personal sees their own plus the shared ones. Creating, changing or
deleting a shared bookmark needs bookmarks:shared. Another user's personal bookmark answers
404, never 403, so ids cannot be probed.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select
from starlette.exceptions import HTTPException

from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
from vtc_api.crud import Limit, Offset, Page, lat_lon, paged, publish
from vtc_api.db.models import Bookmark
from vtc_api.rbac import Permission, permissions_of, require

router = APIRouter(prefix="/bookmarks", tags=["bookmarks"])
User = Annotated[CurrentUser, Depends(require(Permission.BOOKMARKS_PERSONAL))]
Lat = Annotated[float, Field(ge=-90, le=90, allow_inf_nan=False)]
Lon = Annotated[float, Field(ge=-180, le=180, allow_inf_nan=False)]


class BookmarkIn(BaseModel):
    label: str = Field(min_length=1, max_length=200)
    center: tuple[Lat, Lon]  # [lat, lon] like the web ExtentBookmark
    zoom: int = Field(ge=0, le=22)
    shared: bool = False


class BookmarkOut(BaseModel):
    id: uuid.UUID
    label: str
    center: tuple[float, float]
    zoom: int
    shared: bool


def visible(user: CurrentUser) -> Any:
    query = select(Bookmark, func.ST_AsGeoJSON(Bookmark.center, 9))
    return query.where(or_(Bookmark.owner_id == user.id, Bookmark.owner_id.is_(None)))


def out(row: Bookmark, geojson: str) -> BookmarkOut:
    return BookmarkOut(
        id=row.id,
        label=row.label,
        center=lat_lon(geojson),
        zoom=row.zoom,
        shared=row.owner_id is None,
    )


async def fetch(db: Db, user: CurrentUser, bookmark_id: uuid.UUID) -> BookmarkOut:
    row = (await db.execute(visible(user).where(Bookmark.id == bookmark_id))).one_or_none()
    if row is None:
        raise HTTPException(404, "Bookmark not found")
    return out(row[0], row[1])


def may_share(user: CurrentUser, *shared: bool) -> None:
    if any(shared) and Permission.BOOKMARKS_SHARED not in permissions_of(user.roles):
        raise HTTPException(403, "Forbidden")


def apply(row: Bookmark, body: BookmarkIn, user: CurrentUser) -> None:
    row.label, row.zoom = body.label, body.zoom
    row.center = f"SRID=4326;POINT({body.center[1]} {body.center[0]})"
    row.owner_id = None if body.shared else user.id


def snapshot(b: BookmarkOut) -> dict[str, Any]:
    return b.model_dump(mode="json")


@router.get("")
async def list_bookmarks(
    db: Db, user: User, limit: Limit = 100, offset: Offset = 0
) -> Page[BookmarkOut]:
    stmt = visible(user).order_by(Bookmark.label, Bookmark.id)
    total, rows = await paged(db, stmt, limit, offset)
    return Page(items=[out(r[0], r[1]) for r in rows], total=total, limit=limit, offset=offset)


@router.get("/{bookmark_id}")
async def get_bookmark(bookmark_id: uuid.UUID, db: Db, user: User) -> BookmarkOut:
    return await fetch(db, user, bookmark_id)


@router.post("", status_code=201)
async def create_bookmark(body: BookmarkIn, request: Request, db: Db, user: User) -> BookmarkOut:
    may_share(user, body.shared)
    row = Bookmark()
    apply(row, body, user)
    db.add(row)
    await db.flush()
    result = await fetch(db, user, row.id)
    await audit(db, request, "bookmark_created", "bookmark", row.id, after=snapshot(result))
    await db.commit()
    await publish(request, "bookmark", row.id, "created")
    return result


@router.put("/{bookmark_id}")
async def update_bookmark(
    bookmark_id: uuid.UUID, body: BookmarkIn, request: Request, db: Db, user: User
) -> BookmarkOut:
    row = await db.get(Bookmark, bookmark_id, with_for_update=True)
    before = await fetch(db, user, bookmark_id)  # 404 for another user's personal bookmark
    may_share(user, before.shared, body.shared)
    assert row is not None  # fetch found it
    apply(row, body, user)
    await db.flush()
    result = await fetch(db, user, bookmark_id)
    await audit(
        db,
        request,
        "bookmark_updated",
        "bookmark",
        bookmark_id,
        before=snapshot(before),
        after=snapshot(result),
    )
    await db.commit()
    await publish(request, "bookmark", bookmark_id, "updated")
    return result


@router.delete("/{bookmark_id}", status_code=204)
async def delete_bookmark(bookmark_id: uuid.UUID, request: Request, db: Db, user: User) -> None:
    before = await fetch(db, user, bookmark_id)
    may_share(user, before.shared)
    await db.execute(delete(Bookmark).where(Bookmark.id == bookmark_id))
    await audit(db, request, "bookmark_deleted", "bookmark", bookmark_id, before=snapshot(before))
    await db.commit()
    await publish(request, "bookmark", bookmark_id, "deleted")
