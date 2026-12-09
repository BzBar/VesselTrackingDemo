"""Print the API's OpenAPI JSON without a running server or services (`make gen-client`).

Dummy settings: create_app connects to nothing until first use, and the schema does not depend
on config values.
"""

import json

from cryptography.fernet import Fernet
from vtc_api.app import create_app
from vtc_api.settings import Settings

settings = Settings(
    session_secret="x" * 32,
    secrets_key=Fernet.generate_key().decode(),
    database_url="postgresql+asyncpg://openapi@localhost/openapi",
    redis_url="redis://localhost:6379/0",
    allowed_origins=["http://localhost"],
    allowed_hosts=["localhost"],
    app_profile="development",
    feature_simulator=False,
)
print(json.dumps(create_app(settings).openapi(), indent=2, sort_keys=True))
