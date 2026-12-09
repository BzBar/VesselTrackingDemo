"""DB housekeeping jobs. The worker (T-201) schedules these; nothing here runs on its own."""

from datetime import UTC, datetime, timedelta
from typing import Any, cast

from sqlalchemy import CursorResult, delete, text
from sqlalchemy.ext.asyncio import AsyncSession

from vtc_api.db.models import Alert


async def purge_expired_alerts(session: AsyncSession) -> int:
    """Delete alerts resolved more than 1 year ago (NFR-6), commit, return how many.

    The worker (T-201) calls this daily. Logic lives in the SQL function from migration 0001.
    """
    if session.get_bind().dialect.name == "sqlite":  # profile local: no SQL function there
        cutoff = datetime.now(UTC) - timedelta(days=365)
        result = await session.execute(
            delete(Alert).where(Alert.status == "resolved", Alert.resolved_at < cutoff)
        )
        deleted = cast("CursorResult[Any]", result).rowcount
    else:
        deleted = (await session.execute(text("SELECT purge_expired_alerts()"))).scalar_one()
    await session.commit()
    return int(deleted)
