"""ASGI entrypoint: `uvicorn vtc_api.main:app`."""

from vtc_api.app import create_app
from vtc_api.settings import load_settings

app = create_app(load_settings())
