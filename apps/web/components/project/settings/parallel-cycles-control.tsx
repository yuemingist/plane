/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { Switch } from "@makeplane/propel/components/switch";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { extractAPIErrorCode } from "@/components/cycles/cycle-lifecycle-utils";
import { SettingsBoxedControlItem } from "@/components/settings/boxed-control-item";
import { useProject } from "@/hooks/store/use-project";

type Props = {
  workspaceSlug: string;
  projectId: string;
  disabled?: boolean;
};

export const ParallelCyclesControlItem = observer(function ParallelCyclesControlItem({
  workspaceSlug,
  projectId,
  disabled = false,
}: Props) {
  const { t } = useTranslation();
  const { getProjectById, updateProject } = useProject();
  const [isUpdating, setIsUpdating] = useState(false);

  const currentProject = getProjectById(projectId);
  const checked = Boolean(currentProject?.is_parallel_cycles_enabled);

  const handleCheckedChange = async (nextChecked: boolean) => {
    if (!workspaceSlug || !projectId || !currentProject || disabled || isUpdating) return;

    setIsUpdating(true);
    try {
      await updateProject(workspaceSlug, projectId, { is_parallel_cycles_enabled: nextChecked });
      setToast({
        type: "success",
        title: t("toast.success"),
        message: nextChecked
          ? t("project_settings.features.cycles.parallel_enable_success")
          : t("project_settings.features.cycles.parallel_disable_success"),
      });
    } catch (error) {
      const code = extractAPIErrorCode(error);
      setToast({
        type: "error",
        title: t("toast.error"),
        message:
          code === "cycle_date_overlap"
            ? t("project_settings.features.cycles.parallel_overlap_error")
            : t("project_settings.features.toasts.error"),
      });
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <SettingsBoxedControlItem
      title={t("project_settings.features.cycles.parallel_toggle_title")}
      description={t("project_settings.features.cycles.parallel_toggle_description")}
      control={
        <Switch
          size="sm"
          checked={checked}
          disabled={disabled || isUpdating || !currentProject}
          onCheckedChange={(nextChecked) => void handleCheckedChange(nextChecked)}
          aria-label={t("project_settings.features.cycles.parallel_toggle_title")}
        />
      }
    />
  );
});
