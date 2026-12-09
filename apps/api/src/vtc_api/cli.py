"""vtc-admin: bootstrap commands run inside the deployment. No HTTP path creates an admin (G1).

    vtc-admin create-admin --email ops@corp.example [--display-name "Ops"]

The password is prompted twice on a TTY, else read from the first line of stdin. Never argv:
it would land in shell history and the process list. DATABASE_URL comes from the environment.
"""

import argparse
import asyncio
import getpass
import sys

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from vtc_api.db import database_url
from vtc_api.db.models import AuditLog, Role, User, UserRole
from vtc_api.passwords import check_password, hasher


def read_password() -> str:
    if not sys.stdin.isatty():
        return sys.stdin.readline().rstrip("\r\n")
    password = getpass.getpass("Password: ")
    if getpass.getpass("Repeat password: ") != password:
        raise SystemExit("Passwords do not match")
    return password


async def create_admin(url: str, email: str, display_name: str, password: str) -> None:
    engine = create_async_engine(url)
    try:
        async with AsyncSession(engine) as db, db.begin():
            role_id = await db.scalar(select(Role.id).where(Role.key == "system_admin"))
            if role_id is None:
                raise SystemExit("Role system_admin missing: run migrations first")
            user = User(email=email, display_name=display_name, password_hash=hasher.hash(password))
            db.add(user)
            await db.flush()  # unique lower(email) index rejects duplicates here
            db.add(UserRole(user_id=user.id, role_id=role_id))
            after = {"roles": ["system_admin"], "status": "active", "via": "vtc-admin"}
            db.add(
                AuditLog(action="user_created", entity="user", entity_id=str(user.id), after=after)
            )
    except IntegrityError:
        raise SystemExit("A user with that email already exists") from None
    finally:
        await engine.dispose()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="vtc-admin")
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("create-admin", help="create a local system_admin user")
    create.add_argument("--email", required=True)
    create.add_argument("--display-name", help="defaults to the email")
    args = parser.parse_args(argv)

    email = args.email.strip()
    if "@" not in email.strip("@") or len(email) > 320:
        raise SystemExit("--email must be an email address")
    password = read_password()
    try:
        check_password(password, email)
    except ValueError as exc:
        raise SystemExit(f"Weak password: {exc}") from None
    asyncio.run(create_admin(database_url(), email, args.display_name or email, password))
    print(f"Created system_admin {email}")


if __name__ == "__main__":
    main()
