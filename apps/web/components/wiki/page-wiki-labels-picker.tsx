/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useMemo, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import type { LabelOption } from "@plane/blocks/property-select";
import { LabelPill, LabelSelect } from "@plane/blocks/property-select";
import { setToast } from "@plane/blocks/toast";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TPaginatedResponse, TWikiPageLabel } from "@plane/types";
import { useUserPermissions } from "@/hooks/store/user";
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";

const MAX_PAGE_LABELS = 20;

type Props = {
  workspaceSlug: string;
  pageId: string;
  labelIds: string[];
  canEdit: boolean;
  onUpdated?: (nextLabelIds: string[]) => void;
};

export const PageWikiLabelsPicker = observer(function PageWikiLabelsPicker(props: Props) {
  const { workspaceSlug, pageId, labelIds, canEdit, onUpdated } = props;
  const { t } = useTranslation();
  const { allowPermissions } = useUserPermissions();
  const isWorkspaceAdmin = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.WORKSPACE, workspaceSlug);
  const [saving, setSaving] = useState(false);

  const { data: catalog, mutate } = useSWR<TWikiPageLabel[]>(
    workspaceSlug ? ["WORKSPACE_WIKI_LABELS", workspaceSlug] : null,
    () => workspaceWikiService.listLabels(workspaceSlug)
  );

  const selectedOptions = useMemo<LabelOption[]>(() => {
    const labelMap = new Map((catalog ?? []).map((item) => [item.id, item]));
    return labelIds
      .map((id) => labelMap.get(id))
      .filter((item): item is TWikiPageLabel => Boolean(item))
      .map((item) => ({
        id: item.id,
        name: item.name,
        color: item.color,
      }));
  }, [catalog, labelIds]);

  const getValues = useCallback(
    async ({ search }: { search?: string }): Promise<TPaginatedResponse<LabelOption[]>> => {
      const source = catalog ?? (await workspaceWikiService.listLabels(workspaceSlug));
      const q = search?.trim().toLowerCase() ?? "";
      const filtered = q ? source.filter((item) => item.name.toLowerCase().includes(q)) : source;
      return {
        results: filtered.map((item) => ({
          id: item.id,
          name: item.name,
          color: item.color,
        })),
        next_page_results: false,
      };
    },
    [catalog, workspaceSlug]
  );

  const handleChange = async (nextIds: string[]) => {
    if (!canEdit || saving) return;
    if (nextIds.length > MAX_PAGE_LABELS) {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("wiki_labels.max_per_page"),
      });
      return;
    }
    setSaving(true);
    try {
      const response = await workspaceWikiService.replacePageLabels(workspaceSlug, pageId, nextIds);
      onUpdated?.(response.label_ids);
    } catch (error) {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: extractWikiApiError(error).message || t("common.something_went_wrong"),
      });
    } finally {
      setSaving(false);
    }
  };

  if (!canEdit) {
    if (selectedOptions.length === 0) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {selectedOptions.map((label) => (
          <LabelPill key={label.id} label={label} variant="soft" />
        ))}
      </div>
    );
  }

  return (
    <LabelSelect
      variant="select-ghost-md"
      value={selectedOptions}
      getValues={getValues}
      onChange={(ids) => void handleChange(ids)}
      disabled={saving}
      placeholder={t("wiki_labels.add_labels")}
      searchPlaceholder={t("wiki_labels.search_labels")}
      createLabel={
        isWorkspaceAdmin
          ? {
              canCreate: true,
              onCreate: async (newName: string) => {
                const created = await workspaceWikiService.createLabel(workspaceSlug, {
                  name: newName.trim(),
                  color: "#2563EB",
                });
                await mutate();
                return {
                  id: created.id,
                  name: created.name,
                  color: created.color,
                };
              },
            }
          : undefined
      }
    />
  );
});
