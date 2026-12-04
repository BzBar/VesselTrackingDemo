"""DB housekeeping jobs. The worker (T-201) schedules these; nothing here runs on its own."""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def purge_expired_alerts(session: AsyncSession) -> int:
    """Delete alerts resolved more than 1 year ago (NFR-6), commit, return how many.

    The worker (T-201) calls this daily. Logic lives in the SQL function from migration 0001.
    """
    deleted = (await session.execute(text("SELECT purge_expired_alerts()"))).scalar_one()
    await session.commit()
    return int(deleted)
