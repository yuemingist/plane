# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.contrib.postgres.operations import AddIndexConcurrently
from django.db import migrations, models


class Migration(migrations.Migration):
    atomic = False

    dependencies = [("db", "0143_step04_reporting_exports")]

    operations = [
        AddIndexConcurrently(
            model_name="exporterhistory",
            index=models.Index(
                condition=models.Q(deleted_at__isnull=True),
                fields=["workspace", "initiated_by", "type", "-created_at", "-id"],
                name="export_hist_owner_created_idx",
            ),
        ),
        AddIndexConcurrently(
            model_name="issuetimelog",
            index=models.Index(
                condition=models.Q(deleted_at__isnull=True),
                fields=["workspace", "-date", "-created_at", "-id"],
                name="time_log_ws_date_created_idx",
            ),
        ),
    ]
