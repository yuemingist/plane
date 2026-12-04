/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { ShowOutline } from "@makeplane/propel/icons";
// plane imports
import { Badge } from "@makeplane/propel/components/badge";
import { Banner } from "@makeplane/propel/components/banner";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { EmptyStateCompact } from "@plane/blocks/empty-state";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TPageVersion, TWikiVersionDiffResponse } from "@plane/types";
import { renderFormattedDate, renderFormattedTime } from "@plane/utils";
// helpers
import { useQueryParams } from "@/hooks/use-query-params";
import type { EPageStoreType } from "@/hooks/store";
// services
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
// local imports
import { PAGE_NAVIGATION_PANE_VERSION_DIFF_HEAD_PARAM } from "../navigation-pane";
import { PageVersionDiffViewer } from "./diff-viewer";
import type { TVersionEditorProps } from "./editor";

type Props = {
  activeVersion: string | null;
  editorComponent: React.FC<TVersionEditorProps>;
  fetchAllVersions?: (pageId: string) => Promise<TPageVersion[] | undefined>;
  fetchVersionDetails: (pageId: string, versionId: string) => Promise<TPageVersion | undefined>;
  handleClose: () => void;
  handleRestore: (descriptionHTML: string) => Promise<void>;
  pageId: string;
  restoreEnabled: boolean;
  storeType: EPageStoreType;
  workspaceSlug?: string;
};

export const PageVersionsMainContent = observer(function PageVersionsMainContent(props: Props) {
  const {
    activeVersion,
    editorComponent,
    fetchAllVersions,
    fetchVersionDetails,
    handleClose,
    handleRestore,
    pageId,
    restoreEnabled,
    storeType,
    workspaceSlug,
  } = props;
  // navigation
  const router = useRouter();
  const searchParams = useSearchParams();
  const { updateQueryParams } = useQueryParams();
  const diffHead = searchParams.get(PAGE_NAVIGATION_PANE_VERSION_DIFF_HEAD_PARAM);
  // states
  const [isRestoring, setIsRestoring] = useState(false);
  // translation
  const { t } = useTranslation();
  const [isRetrying, setIsRetrying] = useState(false);

  const {
    data: versionDetails,
    error: versionDetailsError,
    mutate: mutateVersionDetails,
  } = useSWR(
    pageId && activeVersion ? `PAGE_VERSION_${activeVersion}` : null,
    pageId && activeVersion ? () => fetchVersionDetails(pageId, activeVersion) : null
  );

  const { data: versionsList } = useSWR<TPageVersion[] | undefined>(
    pageId && activeVersion && (workspaceSlug || fetchAllVersions)
      ? ["PAGE_VERSION_DIFF_LIST", workspaceSlug ?? "", pageId]
      : null,
    async () => {
      if (workspaceSlug) {
        const res = await workspaceWikiService.listPageVersions(workspaceSlug, pageId);
        return res.results;
      }
      return fetchAllVersions?.(pageId);
    }
  );

  const isDiffRequested = Boolean(workspaceSlug && pageId && activeVersion && diffHead && diffHead !== activeVersion);

  const {
    data: diffData,
    error: diffError,
    isLoading: isDiffLoading,
  } = useSWR<TWikiVersionDiffResponse>(
    isDiffRequested ? ["PAGE_VERSION_DIFF", workspaceSlug, pageId, activeVersion, diffHead] : null,
    () => workspaceWikiService.fetchVersionDiff(workspaceSlug!, pageId, activeVersion!, diffHead!)
  );

  const parsedDiffError = diffError ? extractWikiApiError(diffError) : null;
  const isDiffTooLarge = parsedDiffError?.status === 413 || parsedDiffError?.code === "version_diff_too_large";

  const handleDiffHeadChange = (nextHead: string) => {
    const updatedRoute = nextHead
      ? updateQueryParams({ paramsToAdd: { [PAGE_NAVIGATION_PANE_VERSION_DIFF_HEAD_PARAM]: nextHead } })
      : updateQueryParams({ paramsToRemove: [PAGE_NAVIGATION_PANE_VERSION_DIFF_HEAD_PARAM] });
    router.push(updatedRoute);
  };

  const handleRestoreVersion = async () => {
    if (!restoreEnabled) return;
    setIsRestoring(true);
    try {
      await handleRestore(versionDetails?.description_html ?? "<p></p>");
      setToast({
        type: "success",
        title: t("page_navigation_pane.tabs.version_history.restore_success"),
      });
      handleClose();
    } catch {
      setToast({
        type: "error",
        title: t("page_navigation_pane.tabs.version_history.restore_failed"),
      });
    } finally {
      setIsRestoring(false);
    }
  };

  const handleRetry = async () => {
    setIsRetrying(true);
    await mutateVersionDetails();
    setIsRetrying(false);
  };

  const VersionEditor = editorComponent;

  return (
    <div className="flex flex-grow flex-col overflow-hidden">
      {versionDetailsError ? (
        <EmptyStateCompact
          assetKey="unknown"
          rootClassName="grow"
          title={t("common.something_went_wrong")}
          description={t("page_navigation_pane.tabs.version_history.load_error_description")}
          actions={[
            {
              label: t("page_navigation_pane.tabs.version_history.try_again"),
              variant: "secondary",
              onClick: () => void handleRetry(),
              loading: isRetrying,
            },
          ]}
        />
      ) : (
        <>
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-y border-subtle px-5 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <h6 className="text-body-sm-medium text-primary">
                {versionDetails
                  ? `${renderFormattedDate(versionDetails.last_saved_at)} ${renderFormattedTime(versionDetails.last_saved_at)}`
                  : t("page_navigation_pane.tabs.version_history.loading_details")}
              </h6>
              <Badge
                variant="brand"
                size="sm"
                startIcon={<Icon icon={ShowOutline} />}
                label={t("page_navigation_pane.tabs.version_history.view_only")}
              />
              {versionDetails?.attribution_state === "legacy_unknown" && (
                <Badge size="sm" variant="neutral" label={t("wiki_versions.attribution_unknown")} />
              )}
              {workspaceSlug && (
                <label className="flex items-center gap-1.5 text-caption-md-regular text-secondary">
                  <span>{t("wiki_versions.compare_with")}</span>
                  <select
                    aria-label={t("wiki_versions.compare_with")}
                    value={diffHead ?? ""}
                    onChange={(event) => handleDiffHeadChange(event.target.value)}
                    className="rounded-md border border-subtle bg-surface-1 px-2 py-1 text-caption-md-regular text-primary"
                  >
                    <option value="">{t("wiki_versions.single_preview")}</option>
                    <option value="current">
                      {t("page_navigation_pane.tabs.info.version_history.current_version")}
                    </option>
                    {(versionsList ?? [])
                      .filter((v) => v.id !== activeVersion)
                      .map((v) => (
                        <option key={v.id} value={v.id}>
                          {`${renderFormattedDate(v.last_saved_at)} ${renderFormattedTime(v.last_saved_at)}`}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>
            {restoreEnabled && (
              <Button
                variant="primary"
                size="sm"
                stretch="auto"
                label={
                  isRestoring ? t("page_navigation_pane.tabs.version_history.restoring") : t("common.actions.restore")
                }
                onClick={() => void handleRestoreVersion()}
                loading={isRestoring}
              />
            )}
          </div>
          <div className="vertical-scrollbar scrollbar-sm h-full overflow-y-scroll pt-6">
            {isDiffRequested && isDiffTooLarge && (
              <div className="mx-auto mb-4 max-w-[820px] px-5">
                <Banner placement="inline" variant="warning" title={t("wiki_versions.diff_too_large_fallback")} />
              </div>
            )}
            {isDiffRequested && !isDiffTooLarge ? (
              isDiffLoading ? (
                <div className="px-5 py-8 text-center text-body-xs-regular text-tertiary">{t("common.loading")}</div>
              ) : diffError ? (
                <div className="mx-auto max-w-[820px] px-5">
                  <Banner
                    placement="inline"
                    variant="danger"
                    title={parsedDiffError?.message || t("common.something_went_wrong")}
                  />
                </div>
              ) : diffData ? (
                <PageVersionDiffViewer diff={diffData} />
              ) : null
            ) : (
              <VersionEditor activeVersion={activeVersion} storeType={storeType} versionDetails={versionDetails} />
            )}
          </div>
        </>
      )}
    </div>
  );
});
