# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Seed disposable test-only rows for the two-process Live integration test."""

import json
from uuid import uuid4

from django.conf import settings
from django.test import Client

from plane.db.models import (
    Issue,
    Page,
    PageAccessFence,
    PageCollection,
    PageCollectionMember,
    Project,
    ProjectMember,
    ProjectPage,
    User,
    Workspace,
    WorkspaceMember,
)


def create_fixture():
    if settings.SETTINGS_MODULE != "plane.settings.test" or settings.PAGE_LIVE_DEPLOYMENT != "w1-integration":
        raise RuntimeError("Run only against the isolated Page Live integration database")
    run = uuid4().hex[:8]
    a = User.objects.create(username=f"a-{run}", email=f"a-{run}@example.invalid", is_active=True)
    b = User.objects.create(username=f"b-{run}", email=f"b-{run}@example.invalid", is_active=True)
    workspace = Workspace.objects.create(slug=f"live-w1-{run}", owner=a, name=f"Live W1 {run}")
    project = Project.objects.create(workspace=workspace, name="Live test", identifier="LIVE")
    cookies = []
    for user, role in ((a, 20), (b, 15)):
        WorkspaceMember.objects.create(workspace=workspace, member=user, role=role)
        ProjectMember.objects.create(workspace=workspace, project=project, member=user, role=role)
        browser = Client()
        browser.force_login(user)
        cookie = browser.cookies[settings.SESSION_COOKIE_NAME]
        cookies.append(f"{cookie.key}={cookie.value}")
    collection = PageCollection.objects.create(
        project=project, workspace=workspace, name="Restricted test", position=0, visibility="restricted"
    )
    member = ProjectMember.objects.get(project=project, member=b)
    PageCollectionMember.objects.create(collection=collection, project_member=member, role="editor")
    page = Page.objects.create(workspace=workspace, owned_by=a, name="Live test", collection=collection, position=0)
    ProjectPage.objects.create(workspace=workspace, project=project, page=page)
    rich_page = Page.objects.create(workspace=workspace, owned_by=a, name="Rich test")
    ProjectPage.objects.create(workspace=workspace, project=project, page=rich_page)
    legacy_page = Page.objects.create(
        workspace=workspace,
        owned_by=a,
        name="HTML-only legacy source",
        description_html=(
            '<p>Approved legacy text</p><issue-embed-component entity_identifier="legacy-target-metadata" '
            'project_identifier="legacy-project-metadata">legacy target title</issue-embed-component>'
        ),
    )
    ProjectPage.objects.create(workspace=workspace, project=project, page=legacy_page)
    target = Project.objects.create(workspace=workspace, name="Separate target project", identifier="TGT")
    ProjectMember.objects.create(project=target, workspace=workspace, member=a, role=20)
    issue = Issue.objects.create(project=target, name="target-sentinel-not-in-page-data")
    PageAccessFence.objects.create(
        workspace=workspace, protocol_enabled=True, restricted_enabled=True, schema_v2_write_enabled=True
    )
    print(
        json.dumps(
            {
                "slug": workspace.slug,
                "project": str(project.pk),
                "page": str(page.pk),
                "rich_page": str(rich_page.pk),
                "legacy_page": str(legacy_page.pk),
                "rich_issue": str(issue.pk),
                "rich_target_project": str(target.pk),
                "cookies": cookies,
                "member": str(member.pk),
                "collection": str(collection.pk),
                "anchor": bool(settings.PAGE_LIVE_INTERNAL_URL),
            }
        )
    )
