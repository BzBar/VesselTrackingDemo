"""User management for System Admins (SPEC §5.7, T-104).

Users are disabled, never deleted: audit rows and authored objects keep pointing at them.
Every mutation keeps at least one active system_admin (also against self-lockout).
"""

import asyncio
import uuid
from datetime import datetime
from typing import Annotated, Literal

import structlog
from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException

from vtc_api.auth import CurrentUser, Db, kill_sessions, users_with_roles
from vtc_api.db.models import Role, User, UserRole
from vtc_api.passwords import MAX_LENGTH, check_password, hasher
from vtc_api.rbac import Permission, require

RoleKey = Literal["viewer", "dispatcher", "gis_admin", "system_admin"]  # db.models.ROLES
Admin = Annotated[CurrentUser, Depends(require(Permission.USERS_MANAGE))]

log = structlog.get_logger("vtc_api.users")
router = APIRouter(prefix="/users", tags=["users"])


class UserOut(BaseModel):
    id: uuid.UUID
    email: str
    display_name: str
    status: str
    auth_provider: str
    roles: list[str]
    created_at: datetime
    last_login_at: datetime | None


class UserPage(BaseModel):
    items: list[UserOut]
    total: int
    limit: int
    offset: int


class UserCreate(BaseModel):
    email: str = Field(max_length=320)
    display_name: str = Field(min_length=1, max_length=200)
    password: str = Field(max_length=MAX_LENGTH)
    roles: list[RoleKey] = Field(default_factory=list)

    @field_validator("email")
    @classmethod
    def email_shape(cls, v: str) -> str:
        v = v.strip()
        if "@" not in v.strip("@"):  # same rule as vtc-admin create-admin
            raise ValueError("must be an email address")
        return v


class UserUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=200)
    status: Literal["active", "disabled"] | None = None


class RolesBody(BaseModel):
    roles: list[RoleKey]


def out(user: User, roles: list[str]) -> UserOut:
    return UserOut.model_validate(
        {**{k: getattr(user, k) for k in UserOut.model_fields if k != "roles"}, "roles": roles}
    )


async def fetch(db: AsyncSession, user_id: uuid.UUID) -> UserOut:
    row = (await db.execute(users_with_roles().where(User.id == user_id))).one_or_none()
    if row is None:
        raise HTTPException(404, "User not found")
    return out(*row)


async def lock_admins(db: AsyncSession) -> None:
    """Serialize admin-affecting mutations so two of them cannot each remove 'another' admin."""
    await db.execute(select(Role.id).where(Role.key == "system_admin").with_for_update())


async def ensure_admin_left(db: AsyncSession) -> None:
    """Call after flushing a change, before commit; the request rolls back on raise."""
    count = await db.scalar(
        select(func.count())
        .select_from(User)
        .join(UserRole, UserRole.user_id == User.id)
        .join(Role, Role.id == UserRole.role_id)
        .where(Role.key == "system_admin", User.status == "active")
    )
    if not count:
        raise HTTPException(409, "At least one active system_admin must remain")


async def set_roles(db: AsyncSession, user_id: uuid.UUID, roles: list[RoleKey]) -> None:
    await db.execute(delete(UserRole).where(UserRole.user_id == user_id))
    ids = await db.scalars(select(Role.id).where(Role.key.in_(set(roles))))
    db.add_all(UserRole(user_id=user_id, role_id=i) for i in ids)
    await db.flush()


@router.get("")
async def list_users(
    db: Db,
    _: Admin,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> UserPage:
    total = await db.scalar(select(func.count()).select_from(User)) or 0
    rows = await db.execute(users_with_roles().order_by(User.email).limit(limit).offset(offset))
    return UserPage(items=[out(*r) for r in rows], total=total, limit=limit, offset=offset)


@router.post("", status_code=201)
async def create_user(body: UserCreate, db: Db, admin: Admin) -> UserOut:
    try:
        check_password(body.password, body.email)
    except ValueError as exc:
        raise HTTPException(422, f"password: {exc}") from None
    digest = await asyncio.to_thread(hasher.hash, body.password)
    user = User(email=body.email, display_name=body.display_name, password_hash=digest)
    db.add(user)
    try:
        await db.flush()  # unique lower(email) index rejects duplicates here
    except IntegrityError:
        raise HTTPException(409, "A user with that email already exists") from None
    await set_roles(db, user.id, body.roles)
    result = await fetch(db, user.id)
    await db.commit()
    log.info("user_created", user_id=str(user.id), by=str(admin.id))  # T-105 audit hook
    return result


@router.patch("/{user_id}")
async def update_user(
    user_id: uuid.UUID, body: UserUpdate, request: Request, db: Db, admin: Admin
) -> UserOut:
    await lock_admins(db)
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "User not found")
    if body.display_name is not None:
        user.display_name = body.display_name
    disabling = body.status == "disabled" and user.status != "disabled"
    if body.status is not None:
        user.status = body.status
    await db.flush()
    await ensure_admin_left(db)
    result = await fetch(db, user_id)
    await db.commit()
    if disabling:  # after commit: a failed commit must not log the user out
        await kill_sessions(request.app.state.redis, user_id)
    log.info("user_updated", user_id=str(user_id), by=str(admin.id))  # T-105 audit hook
    return result


@router.put("/{user_id}/roles")
async def replace_roles(user_id: uuid.UUID, body: RolesBody, db: Db, admin: Admin) -> UserOut:
    await lock_admins(db)
    if await db.get(User, user_id) is None:
        raise HTTPException(404, "User not found")
    await set_roles(db, user_id, body.roles)
    await ensure_admin_left(db)
    result = await fetch(db, user_id)
    await db.commit()
    log.info("user_roles_set", user_id=str(user_id), by=str(admin.id))  # T-105 audit hook
    return result
