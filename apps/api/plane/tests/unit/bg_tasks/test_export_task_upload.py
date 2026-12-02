# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""V2 objects never publish a presigned URL and must reject anonymous reads."""

import io
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import pytest
from botocore import UNSIGNED
from botocore.exceptions import ClientError

from plane.bgtasks.export_task import ExportFailed, upload_to_s3
from plane.utils.report_exports import storage_key

pytestmark = pytest.mark.unit


@pytest.mark.parametrize("use_minio", [True, False])
def test_export_upload_requires_private_v2_object(settings, use_minio):
    settings.USE_MINIO = use_minio
    settings.AWS_S3_ENDPOINT_URL = "http://test-minio:9000" if use_minio else None
    settings.AWS_EXPORT_STORAGE_BUCKET_NAME = "private-exports"
    signed, anonymous = Mock(), Mock()
    anonymous.get_object.side_effect = ClientError({"ResponseMetadata": {"HTTPStatusCode": 403}}, "GetObject")
    job = SimpleNamespace(workspace_id=uuid4(), pk=uuid4())
    key = storage_key(job)

    with patch("plane.utils.report_exports.boto3.client", side_effect=[signed, anonymous]) as factory:
        upload_to_s3(io.BytesIO(b"zip"), key)

    assert key == f"exports-v2/{job.workspace_id}/{job.pk}.zip"
    assert signed.upload_fileobj.call_args.args[1:] == ("private-exports", key)
    assert "ACL" not in signed.upload_fileobj.call_args.kwargs["ExtraArgs"]
    signed.generate_presigned_url.assert_not_called()
    assert factory.call_args_list[0].kwargs["config"].signature_version == "s3v4"
    assert factory.call_args_list[1].kwargs["config"].signature_version is UNSIGNED
    anonymous.get_object.assert_called_once_with(Bucket="private-exports", Key=key, Range="bytes=0-0")


def test_upload_refuses_public_bucket(settings):
    settings.AWS_EXPORT_STORAGE_BUCKET_NAME = "misconfigured-exports"
    signed, anonymous = Mock(), Mock()
    body = io.BytesIO(b"z")
    anonymous.get_object.return_value = {"Body": body}
    with patch("plane.utils.report_exports.boto3.client", side_effect=[signed, anonymous]):
        with pytest.raises(ExportFailed, match="storage_unavailable"):
            upload_to_s3(io.BytesIO(b"zip"), f"exports-v2/{uuid4()}/{uuid4()}.zip")
    assert body.closed
