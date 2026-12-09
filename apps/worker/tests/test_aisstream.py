"""aisstream adapter against a local fake WebSocket server (no key, no internet)."""

import asyncio
import json
import logging
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest
from cryptography.fernet import Fernet
from vtc_api.net.aisstream import AisStreamError
from vtc_api.net.safe_fetch import EgressSettings, SafeFetchError
from vtc_worker.adapters import AdapterContext, Source, TrackQueue
from vtc_worker.aisstream import AisStreamAdapter
from websockets.asyncio.server import ServerConnection, serve

SAMPLE = [
    json.loads(line)
    for line in (Path(__file__).parent / "fixtures" / "aisstream_sample.jsonl")
    .read_text()
    .splitlines()
]
KEY = "k3y-do-not-leak"
Handler = Callable[[ServerConnection], Awaitable[None]]


@pytest.fixture(autouse=True)
def secrets_key(monkeypatch: pytest.MonkeyPatch) -> Fernet:
    key = Fernet.generate_key()
    monkeypatch.setenv("SECRETS_KEY", key.decode())
    return Fernet(key)


@asynccontextmanager
async def fake_server(handler: Handler) -> AsyncIterator[int]:
    async with serve(handler, "127.0.0.1", 0) as server:
        yield server.sockets[0].getsockname()[1]


def make_ctx(
    fernet: Fernet, port: int, *, config: dict[str, Any] | None = None, url: str | None = None
) -> AdapterContext:
    src = Source(
        uuid.uuid4(), "ais", "aisstream", "vessel", url or f"ws://127.0.0.1:{port}/v0/stream",
        config or {}, None, 0, fernet.encrypt(KEY.encode()),
    )  # fmt: skip
    return AdapterContext(
        src, TrackQueue(100), EgressSettings(internal_allowlist=[f"127.0.0.1:{port}"])
    )


async def test_subscribes_with_key_and_bbox_and_emits_merged_tracks(secrets_key: Fernet) -> None:
    first: list[Any] = []

    async def handler(ws: ServerConnection) -> None:
        first.append(json.loads(await ws.recv()))
        for m in SAMPLE:
            await ws.send(json.dumps(m))
        await ws.wait_closed()

    async with fake_server(handler) as port:
        ctx = make_ctx(secrets_key, port, config={"bbox": [5.0, 95.0, 21.0, 106.0]})
        task = asyncio.create_task(AisStreamAdapter().run(ctx))
        batch = await asyncio.wait_for(ctx._queue.get(), 5)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert first == [{
        "APIKey": KEY, "BoundingBoxes": [[[5.0, 95.0], [21.0, 106.0]]],
        "FilterMessageTypes": ["PositionReport", "ShipStaticData", "StandardClassBPositionReport"],
    }]  # fmt: skip
    (t,) = batch
    assert (t.identifier, t.name, t.vessel_type, t.destination) == (
        "567123456",
        "SEA PEARL",
        70,
        "LAEM CHABANG",
    )
    assert (t.speed_kts, t.heading_deg, t.nav_status) == (12.3, 87.0, "Under way using engine")
    assert ctx.last_ok_at is not None


async def test_bad_key_is_rejected_without_leaking_it(
    secrets_key: Fernet, caplog: pytest.LogCaptureFixture
) -> None:
    async def handler(ws: ServerConnection) -> None:
        await ws.recv()
        await ws.send(json.dumps({"error": "Api Key Is Not Valid"}))

    caplog.set_level(logging.DEBUG)
    async with fake_server(handler) as port:
        with pytest.raises(AisStreamError, match="^rejected$") as exc:
            await AisStreamAdapter().run(make_ctx(secrets_key, port))
    logged = [
        r.getMessage() for r in caplog.records if r.name != "websockets.server"
    ]  # the fake server logs the frame
    assert KEY not in repr(exc.value) and KEY not in "\n".join(logged)


async def test_closed_connection_raises_so_the_supervisor_restarts_it(secrets_key: Fernet) -> None:
    async def handler(ws: ServerConnection) -> None:
        await ws.recv()
        await ws.close()

    async with fake_server(handler) as port:
        with pytest.raises(AisStreamError, match="^closed$"):
            await AisStreamAdapter().run(make_ctx(secrets_key, port))


async def test_nothing_listening_is_connect_failed(secrets_key: Fernet) -> None:
    async with fake_server(lambda ws: asyncio.sleep(0)) as port:
        pass
    with pytest.raises(AisStreamError, match="^connect_failed$"):
        await AisStreamAdapter().run(make_ctx(secrets_key, port))


@pytest.mark.parametrize(
    "url",
    [
        "wss://evil.example.com/v0/stream",
        "ws://stream.aisstream.io/v0/stream",
        "https://stream.aisstream.io/",
    ],
)
async def test_host_must_pass_the_egress_allowlist(secrets_key: Fernet, url: str) -> None:
    ctx = make_ctx(secrets_key, 1, url=url)
    ctx.egress = EgressSettings(egress_allowlist=["stream.aisstream.io"])
    with pytest.raises(SafeFetchError):
        await AisStreamAdapter().run(ctx)


async def test_missing_or_unreadable_key_fails_before_connecting(
    secrets_key: Fernet, monkeypatch: pytest.MonkeyPatch
) -> None:
    ctx = make_ctx(secrets_key, 1)
    monkeypatch.setenv("SECRETS_KEY", Fernet.generate_key().decode())
    with pytest.raises(AisStreamError, match="^secret_unreadable$"):
        await AisStreamAdapter().run(ctx)


async def test_worker_puts_the_vessel_with_its_type_on_the_map(
    secrets_key: Fernet, tmp_path: Path
) -> None:
    from test_local_worker import make_worker
    from vtc_api.db.models import DataSource
    from vtc_api.local import init_schema
    from vtc_worker.app import Worker

    replies: list[list[Any]] = [SAMPLE]

    async def handler(ws: ServerConnection) -> None:
        await ws.recv()
        for m in replies.pop(0) if replies else [{"error": "Api Key Is Not Valid"}]:
            await ws.send(json.dumps(m))
        await ws.wait_closed()

    async with fake_server(handler) as port:
        base = make_worker(tmp_path, f"fakeredis://{uuid.uuid4().hex}")
        worker = Worker(base.settings, EgressSettings(internal_allowlist=[f"127.0.0.1:{port}"]))
        await init_schema(worker.engine)
        async with worker.db() as s:
            s.add(DataSource(
                alias="ais", adapter_kind="aisstream", domain="vessel", enabled=True,
                endpoint_url=f"ws://127.0.0.1:{port}/v0/stream", config={},
                secret_enc=secrets_key.encrypt(KEY.encode()),
            ))  # fmt: skip
            await s.commit()
        stop = asyncio.Event()
        run = asyncio.create_task(worker.run(stop))
        try:
            async with asyncio.timeout(10):
                while not (h := await worker.redis.hgetall("track:vessel:567123456")):
                    await asyncio.sleep(0.1)
        finally:
            stop.set()
            await run
    assert (h["vessel_type"], h["name"], h["speed_kts"]) == ("70", "SEA PEARL", "12.3")


async def test_wss_connects_to_the_vetted_ip_and_checks_the_certificate_for_the_name(
    secrets_key: Fernet, tmp_path: Path
) -> None:
    import datetime
    import ssl

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    async def resolver(host: str, port: int) -> list[str]:
        return ["127.0.0.1"]

    def certificate(name: str) -> tuple[ec.EllipticCurvePrivateKey, x509.Certificate]:
        key = ec.generate_private_key(ec.SECP256R1())
        subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
        now = datetime.datetime.now(datetime.UTC)
        cert = (
            x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(name)]), critical=False)
            .sign(key, hashes.SHA256())
        )  # fmt: skip
        return key, cert

    async def handler(ws: ServerConnection) -> None:
        await ws.recv()
        for m in SAMPLE:
            await ws.send(json.dumps(m))
        await ws.wait_closed()

    key, cert = certificate("fake.internal")
    pem = tmp_path / "ca.pem"
    pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (tmp_path / "key.pem").write_bytes(key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ))  # fmt: skip
    server_ssl = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_ssl.load_cert_chain(pem, tmp_path / "key.pem")
    async with serve(handler, "127.0.0.1", 0, ssl=server_ssl) as server:
        port = server.sockets[0].getsockname()[1]
        ctx = make_ctx(secrets_key, port, url=f"wss://fake.internal:{port}/v0/stream")
        ctx.egress = EgressSettings(internal_allowlist=[f"fake.internal:{port}"], ca_bundle=pem)
        task = asyncio.create_task(AisStreamAdapter(resolver=resolver).run(ctx))
        batch = await asyncio.wait_for(ctx._queue.get(), 5)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert batch[0].identifier == "567123456"
