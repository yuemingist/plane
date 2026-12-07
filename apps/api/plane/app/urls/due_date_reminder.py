# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.app.views.project.due_date_reminder import ProjectDueDateReminderSettingEndpoint

urlpatterns = [
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/due-date-reminder-settings/",
        ProjectDueDateReminderSettingEndpoint.as_view(),
        name="project-due-date-reminder-settings",
    ),
]
