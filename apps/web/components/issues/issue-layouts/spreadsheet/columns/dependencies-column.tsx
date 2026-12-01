/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { Row } from "@plane/blocks/layout";
import type { TIssue } from "@plane/types";
import { IssueDependenciesBadge } from "@/components/issues/issue-dependencies-badge";

type Props = {
  issue: TIssue;
};

export const SpreadsheetDependenciesColumn = observer(function SpreadsheetDependenciesColumn(props: Props) {
  const { issue } = props;

  return (
    <Row className="flex h-11 w-full items-center border-b-[0.5px] border-subtle py-1 group-[.selected-issue-row]:bg-accent-primary/5 hover:bg-layer-transparent-hover group-[.selected-issue-row]:hover:bg-accent-primary/10">
      <IssueDependenciesBadge issue={issue} isEpic={issue.is_epic} />
    </Row>
  );
});
