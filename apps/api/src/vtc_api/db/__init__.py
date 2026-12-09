"""Persistent model (SPEC §6.1), Alembic migrations and dev seed.

Lives in vtc_api so the worker (T-201) can import the same models for the assets snapshot.
"""

import os
from collections.abc import AsyncIterator

from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession


def database_url() -> str:
    """DATABASE_URL for migrations and seed (they run without the full API settings)."""
    url = os.environ.get("DATABASE_URL", "")
    if not url.startswith("postgresql+asyncpg://"):
        raise SystemExit("DATABASE_URL must be set and start with postgresql+asyncpg://")
    return url


async def get_db(request: Request) -> AsyncIterator[AsyncSession]:
    """FastAPI dependency: one session per request from the app's pool (create_app)."""
    async with request.app.state.db() as session:
        yield session
