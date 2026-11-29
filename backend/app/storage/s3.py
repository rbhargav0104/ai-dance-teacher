"""Private S3-compatible object storage (production): Supabase Storage via its S3 endpoint,
or any S3 API (MinIO in CI, AWS S3, R2).

The bucket must be private; objects are only ever served through the API's short-lived,
owner-bound signed media links (ranged GETs are proxied), never by public bucket URLs.
"""

from __future__ import annotations

import os
import shutil
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Any

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.storage.base import validate_key

if TYPE_CHECKING:
    from mypy_boto3_s3 import S3Client
    from mypy_boto3_s3.type_defs import ObjectIdentifierTypeDef

CHUNK = 256 * 1024
_MISSING = {"404", "NoSuchKey", "NotFound"}


def _missing(exc: ClientError) -> bool:
    response: dict[str, Any] = dict(exc.response)
    code = str(response.get("Error", {}).get("Code", ""))
    status = str(response.get("ResponseMetadata", {}).get("HTTPStatusCode", ""))
    return code in _MISSING or status == "404"


class S3ObjectStorage:
    provider = "s3"

    def __init__(
        self,
        *,
        bucket: str,
        endpoint_url: str | None,
        region: str,
        access_key_id: str,
        secret_access_key: str,
        tmp_dir: Path,
        key_prefix: str = "",
        force_path_style: bool = True,
        client: S3Client | None = None,
    ) -> None:
        self.bucket = bucket
        self.key_prefix = key_prefix.strip("/")
        self.tmp_dir = tmp_dir
        self.client: S3Client = client or boto3.client(
            "s3",
            endpoint_url=endpoint_url or None,
            region_name=region,
            aws_access_key_id=access_key_id,
            aws_secret_access_key=secret_access_key,
            config=Config(
                s3={"addressing_style": "path" if force_path_style else "auto"},
                signature_version="s3v4",
                retries={"max_attempts": 3, "mode": "standard"},
                connect_timeout=10,
                read_timeout=60,
            ),
        )

    def _k(self, key: str) -> str:
        validate_key(key)
        return f"{self.key_prefix}/{key}" if self.key_prefix else key

    # -- writes ----------------------------------------------------------------------------
    def put_file(self, key: str, source: Path) -> int:
        self.client.upload_file(str(source), self.bucket, self._k(key))
        return self.size(key)

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=self._k(key))

    def delete_prefix(self, prefix: str) -> int:
        base = self._k(prefix.rstrip("/"))
        count = 0
        # The exact key (a single object) and everything under "<prefix>/" — never "<prefix>x".
        if self.exists(prefix.rstrip("/")):
            self.client.delete_object(Bucket=self.bucket, Key=base)
            count += 1
        paginator = self.client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=self.bucket, Prefix=base + "/"):
            keys: list[ObjectIdentifierTypeDef] = [
                {"Key": o["Key"]} for o in page.get("Contents", [])
            ]
            for i in range(0, len(keys), 1000):
                batch = keys[i : i + 1000]
                res = self.client.delete_objects(
                    Bucket=self.bucket, Delete={"Objects": batch, "Quiet": True}
                )
                if res.get("Errors"):
                    raise OSError(f"could not delete {len(res['Errors'])} objects")
                count += len(batch)
        return count

    # -- reads -----------------------------------------------------------------------------
    def exists(self, key: str) -> bool:
        try:
            self.client.head_object(Bucket=self.bucket, Key=self._k(key))
            return True
        except ClientError as exc:
            if _missing(exc):
                return False
            raise

    def size(self, key: str) -> int:
        try:
            head = self.client.head_object(Bucket=self.bucket, Key=self._k(key))
        except ClientError as exc:
            if _missing(exc):
                raise FileNotFoundError(key) from exc
            raise
        return int(head["ContentLength"])

    @contextmanager
    def open_local(self, key: str) -> Iterator[Path]:
        self.tmp_dir.mkdir(parents=True, exist_ok=True)
        work = Path(tempfile.mkdtemp(dir=self.tmp_dir, prefix="dl-"))  # 0700, ours alone
        try:
            dest = work / f"object{Path(key).suffix[:10]}"
            try:
                self.client.download_file(self.bucket, self._k(key), str(dest))
            except ClientError as exc:
                if _missing(exc):
                    raise FileNotFoundError(key) from exc
                raise
            os.chmod(dest, 0o600)
            yield dest
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def read_range(self, key: str, start: int, length: int) -> Iterator[bytes]:
        if length <= 0:
            return
        try:
            obj = self.client.get_object(
                Bucket=self.bucket, Key=self._k(key), Range=f"bytes={start}-{start + length - 1}"
            )
        except ClientError as exc:
            if _missing(exc):
                raise FileNotFoundError(key) from exc
            raise
        body = obj["Body"]
        try:
            yield from body.iter_chunks(CHUNK)
        finally:
            body.close()

    def healthy(self) -> bool:
        try:
            self.client.head_bucket(Bucket=self.bucket)
            return True
        except (ClientError, BotoCoreError):
            return False
