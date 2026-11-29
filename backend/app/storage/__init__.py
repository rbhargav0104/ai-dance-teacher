from __future__ import annotations

from functools import lru_cache

from app.config import StorageProvider, get_settings
from app.storage.base import ObjectStorage
from app.storage.local import LocalObjectStorage


@lru_cache(maxsize=1)
def get_storage() -> ObjectStorage:
    settings = get_settings()
    if settings.storage_provider is StorageProvider.local:
        return LocalObjectStorage(settings.objects_dir)
    from app.storage.s3 import S3ObjectStorage

    endpoint, bucket = settings.resolved_s3
    if not bucket:
        raise RuntimeError("object storage bucket is not configured (S3_BUCKET)")
    return S3ObjectStorage(
        bucket=bucket,
        endpoint_url=endpoint,
        region=settings.s3_region,
        access_key_id=settings.s3_access_key_id,
        secret_access_key=settings.s3_secret_access_key,
        tmp_dir=settings.tmp_dir,
        key_prefix=settings.s3_key_prefix,
        force_path_style=settings.s3_force_path_style,
    )
