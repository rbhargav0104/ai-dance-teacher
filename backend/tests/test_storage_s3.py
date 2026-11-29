"""Private S3-compatible storage adapter (Supabase Storage's S3 endpoint in production).

Runs against a real S3 HTTP endpoint: MinIO in CI (`S3_TEST_ENDPOINT`), otherwise moto's
threaded S3 server locally. The same contract is checked for the local adapter.
"""

from __future__ import annotations

import os
import shutil
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import REPO_ROOT
from app.storage.base import InvalidObjectKey, ObjectStorage
from app.storage.local import LocalObjectStorage
from tests.conftest import _clear_caches

ACCESS = os.environ.get("S3_TEST_ACCESS_KEY_ID", "testing-access")
SECRET = os.environ.get("S3_TEST_SECRET_ACCESS_KEY", "testing-secret-key")


@pytest.fixture(scope="session")
def s3_endpoint() -> Iterator[str]:
    url = os.environ.get("S3_TEST_ENDPOINT")
    if url:
        yield url
        return
    moto_server = pytest.importorskip("moto.server")
    server = moto_server.ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    server.start()
    host, port = server.get_host_and_port()
    try:
        yield f"http://{host}:{port}"
    finally:
        server.stop()


def _client(endpoint: str) -> Any:
    import boto3

    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        region_name="us-east-1",
        aws_access_key_id=ACCESS,
        aws_secret_access_key=SECRET,
    )


@pytest.fixture
def bucket(s3_endpoint: str) -> Iterator[str]:
    name = f"adt-test-{uuid.uuid4().hex[:12]}"
    c = _client(s3_endpoint)
    c.create_bucket(Bucket=name)
    yield name
    for page in c.get_paginator("list_objects_v2").paginate(Bucket=name):
        for o in page.get("Contents", []):
            c.delete_object(Bucket=name, Key=o["Key"])
    c.delete_bucket(Bucket=name)


def _keys(endpoint: str, bucket: str) -> list[str]:
    out: list[str] = []
    for page in _client(endpoint).get_paginator("list_objects_v2").paginate(Bucket=bucket):
        out += [o["Key"] for o in page.get("Contents", [])]
    return sorted(out)


def _s3(endpoint: str, bucket: str, tmp: Path, prefix: str = "") -> ObjectStorage:
    from app.storage.s3 import S3ObjectStorage

    return S3ObjectStorage(
        bucket=bucket,
        endpoint_url=endpoint,
        region="us-east-1",
        access_key_id=ACCESS,
        secret_access_key=SECRET,
        tmp_dir=tmp,
        key_prefix=prefix,
    )


@pytest.fixture(params=["local", "s3"])
def store(
    request: pytest.FixtureRequest, tmp_path: Path, s3_endpoint: str, bucket: str
) -> ObjectStorage:
    if request.param == "local":
        return LocalObjectStorage(tmp_path / "objects")
    return _s3(s3_endpoint, bucket, tmp_path / "tmp")


def test_storage_contract(store: ObjectStorage, tmp_path: Path) -> None:
    src = tmp_path / "in.bin"
    payload = bytes(range(256)) * 4000  # ~1 MB, crosses chunk boundaries
    src.write_bytes(payload)
    assert store.put_file("users/u1/projects/p1/source.mp4", src) == len(payload)
    assert store.put_file("users/u1/projects/p1/frames/f1.jpg", src) == len(payload)
    assert store.put_file("users/u1/projects/p10/source.mp4", src) == len(payload)
    assert store.exists("users/u1/projects/p1/source.mp4")
    assert not store.exists("users/u1/projects/p1/nope.mp4")
    assert store.size("users/u1/projects/p1/source.mp4") == len(payload)
    with pytest.raises(FileNotFoundError):
        store.size("users/u1/projects/p1/nope.mp4")
    got = b"".join(store.read_range("users/u1/projects/p1/source.mp4", 1000, 300_000))
    assert got == payload[1000:301_000]
    with store.open_local("users/u1/projects/p1/source.mp4") as path:
        assert path.read_bytes() == payload
    with pytest.raises(FileNotFoundError), store.open_local("users/u1/projects/p1/nope.mp4"):
        pass
    # Prefix delete removes exactly that dance — never the neighbour "p10".
    assert store.delete_prefix("users/u1/projects/p1") == 2
    assert not store.exists("users/u1/projects/p1/source.mp4")
    assert store.exists("users/u1/projects/p10/source.mp4")
    assert store.delete_prefix("users/u1/projects/p1") == 0
    store.delete("users/u1/projects/p10/source.mp4")
    store.delete("users/u1/projects/p10/source.mp4")  # idempotent
    assert not store.exists("users/u1/projects/p10/source.mp4")
    for bad in ("../x", "/abs", "a//b"):
        with pytest.raises(InvalidObjectKey):
            store.exists(bad)
    assert store.healthy()


def test_s3_temp_copies_are_private_and_removed(
    s3_endpoint: str, bucket: str, tmp_path: Path
) -> None:
    store = _s3(s3_endpoint, bucket, tmp_path / "tmp", prefix="env-a")
    src = tmp_path / "in.bin"
    src.write_bytes(b"x" * 10)
    store.put_file("users/u/a.mp4", src)
    assert _keys(s3_endpoint, bucket) == ["env-a/users/u/a.mp4"]  # key prefix applied
    with store.open_local("users/u/a.mp4") as path:
        assert (path.stat().st_mode & 0o777) == 0o600
        assert path.parent.parent == tmp_path / "tmp"
        assert (path.parent.stat().st_mode & 0o777) == 0o700
    with pytest.raises(RuntimeError), store.open_local("users/u/a.mp4"):
        raise RuntimeError("pipeline failed")
    assert list((tmp_path / "tmp").iterdir()) == []  # no copy left behind, success or failure
    # A wrong bucket / credentials is unhealthy, not an exception.
    assert _s3(s3_endpoint, f"missing-{uuid.uuid4().hex[:8]}", tmp_path).healthy() is False


@pytest.fixture
def s3_api(
    migrated: Path, monkeypatch: pytest.MonkeyPatch, s3_endpoint: str, bucket: str
) -> Iterator[TestClient]:
    monkeypatch.setenv("STORAGE_PROVIDER", "s3")
    monkeypatch.setenv("S3_ENDPOINT_URL", s3_endpoint)
    monkeypatch.setenv("S3_BUCKET", bucket)
    monkeypatch.setenv("S3_ACCESS_KEY_ID", ACCESS)
    monkeypatch.setenv("S3_SECRET_ACCESS_KEY", SECRET)
    monkeypatch.setenv("MAX_DURATION_SECONDS", "20")
    _clear_caches()
    from app.main import create_app

    with TestClient(create_app()) as c:
        yield c


def test_api_on_s3_upload_stream_reject_delete(
    s3_api: TestClient, media: dict[str, Path], s3_endpoint: str, bucket: str, migrated: Path
) -> None:
    health = s3_api.get("/api/health").json()
    assert health["storage"]["ok"] is True and health["storage_provider"] == "s3"
    auth = {"Authorization": f"Bearer {s3_api.post('/api/session').json()['token']}"}
    data = media["valid.mp4"].read_bytes()
    res = s3_api.post("/api/projects", headers=auth, files={"file": ("a.mp4", data)})
    assert res.status_code == 201, res.text
    pid = res.json()["id"]
    keys = _keys(s3_endpoint, bucket)
    assert len(keys) == 1 and keys[0].startswith("users/") and pid in keys[0]
    url = s3_api.get(f"/api/projects/{pid}/media/source", headers=auth).json()["url"]
    part = s3_api.get(url, headers={"Range": "bytes=100-1099"})
    assert part.status_code == 206 and part.content == data[100:1100]
    assert part.headers["content-range"] == f"bytes 100-1099/{len(data)}"
    full = s3_api.get(url)
    assert full.status_code == 200 and full.content == data
    # Rejected uploads leave nothing in the bucket.
    bad = s3_api.post("/api/projects", headers=auth, files={"file": ("x.mp4", b"not a video")})
    assert bad.status_code >= 400
    assert _keys(s3_endpoint, bucket) == keys
    assert s3_api.delete(f"/api/projects/{pid}", headers=auth).status_code == 204
    assert _keys(s3_endpoint, bucket) == []
    assert s3_api.get(url).status_code == 404
    assert not [p for p in (migrated / "data").rglob("dl-*")]  # no temp copies left


MODEL = REPO_ROOT / "models" / "pose_landmarker_full.task"
BOY = REPO_ROOT / "fixtures" / "references" / "mixkit_boy_funny_28289.mp4"


@pytest.mark.skipif(
    not MODEL.is_file() or not shutil.which("ffmpeg"), reason="pose model / ffmpeg missing"
)
def test_real_analysis_reads_and_writes_through_s3(
    s3_api: TestClient, monkeypatch: pytest.MonkeyPatch, s3_endpoint: str, bucket: str, env: Path
) -> None:
    pytest.importorskip("mediapipe")
    from app.config import get_settings
    from app.jobs.worker import get_worker

    monkeypatch.setattr(get_settings(), "model_path", MODEL)
    auth = {"Authorization": f"Bearer {s3_api.post('/api/session').json()['token']}"}
    with BOY.open("rb") as fh:
        pid = s3_api.post("/api/projects", headers=auth, files={"file": (BOY.name, fh)}).json()[
            "id"
        ]
    assert s3_api.post(f"/api/projects/{pid}/analysis", headers=auth).status_code == 202
    assert get_worker().run_once() is True
    project = s3_api.get(f"/api/projects/{pid}", headers=auth).json()
    assert project["status"] == "analyzed", project
    names = {k.rsplit("/", 1)[1] for k in _keys(s3_endpoint, bucket)}
    assert {"canonical.mp4", "poster.jpg"} <= names
    sections = s3_api.get(f"/api/projects/{pid}/segments", headers=auth).json()["sections"]
    thumb = s3_api.get(sections[0]["thumbnail_url"])
    assert thumb.status_code == 200 and thumb.content[:2] == b"\xff\xd8"  # JPEG from S3
    assert not [p for p in (env / "data").rglob("dl-*")]
    assert s3_api.delete(f"/api/projects/{pid}", headers=auth).status_code == 204
    assert _keys(s3_endpoint, bucket) == []
