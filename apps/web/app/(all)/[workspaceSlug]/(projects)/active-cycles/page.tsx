/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams } from "react-router";
// components
import { WorkspaceActiveCyclesView } from "@/components/active-cycles/workspace-active-cycles-view";
import { PageHead } from "@/components/core/page-title";
// hooks
import { useWorkspace } from "@/hooks/store/use-workspace";

function WorkspaceActiveCyclesPage() {
  const { workspaceSlug = "" } = useParams<{ workspaceSlug: string }>();
  const { currentWorkspace } = useWorkspace();
  // derived values
  const pageTitle = currentWorkspace?.name ? `${currentWorkspace?.name} - Active Cycles` : undefined;

  return (
    <>
      <PageHead title={pageTitle} />
      <WorkspaceActiveCyclesView workspaceSlug={workspaceSlug} />
    </>
  );
}

export default observer(WorkspaceActiveCyclesPage);
