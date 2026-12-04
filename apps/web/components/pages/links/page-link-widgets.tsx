/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useRef, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useSWRConfig } from "swr";
import useSWRInfinite, { unstable_serialize } from "swr/infinite";
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import type { TPageWorkItemLink, TWorkItemPageLink, TWikiCursorPage } from "@plane/types";
import { useUser } from "@/hooks/store/user";
import { workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
import type { TPageInstance } from "@/store/pages/base-page";
import { PageLinkDialog } from "./link-dialog";
import { PageLinkTargetPicker } from "./target-picker";

function cursorKey<T>(scope: readonly string[], enabled: boolean) {
  return (index: number, previous: TWikiCursorPage<T> | null) =>
    !enabled || (index !== 0 && !previous?.next_cursor) ? null : [...scope, previous?.next_cursor ?? null];
}

const linkOptions = { refreshInterval: 30_000, shouldRetryOnError: false, revalidateAll: true };

export const PageWorkItemLinks = observer(function PageWorkItemLinks({ page }: { page: TPageInstance }) {
  const slug = useParams().workspaceSlug?.toString() ?? "";
  const { data: user } = useUser();
  const id = page.id ?? "";
  const canRead = page.capabilities?.can_read ?? page.canCurrentUserAccessPage;
  if (!user?.id || !slug || !id || !canRead) return null;
  return (
    <PageWorkItemLinksList
      key={`${user.id}:${slug}:${id}`}
      scope={["PAGE_WORK_ITEM_LINKS", slug, id, user.id]}
      canEdit={page.isContentEditable}
    />
  );
});

function PageWorkItemLinksList({ scope, canEdit }: { scope: string[]; canEdit: boolean }) {
  const { t } = useTranslation();
  const [, slug, pageId, userId] = scope;
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const list = useSWRInfinite<TWikiCursorPage<TPageWorkItemLink>>(
    cursorKey<TPageWorkItemLink>(scope, true),
    (key) => workspaceWikiService.listPageWorkItemLinks(slug, pageId, key.at(-1) ?? undefined),
    linkOptions
  );
  const { mutate } = useSWRConfig();
  const mutateLink = async (id: string, remove: boolean, projectId?: string) => {
    if (!canEdit || pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      if (remove) await workspaceWikiService.unlinkPageWorkItem(slug, pageId, id);
      else await workspaceWikiService.linkPageWorkItem(slug, pageId, id);
      setPicking(false);
    } catch {
      setFailed(true);
    } finally {
      const invalidateReverse = projectId
        ? revalidateWorkItemPageLinks(mutate, slug, projectId, id, userId)
        : undefined;
      await Promise.allSettled([list.mutate(), invalidateReverse]);
      pending.current = false;
      setBusy(false);
    }
  };
  const rows = new Map(list.data?.flatMap(({ results }) => results.map((row) => [row.issue_id, row] as const)));
  return (
    <section className="mt-5 space-y-2 border-t border-subtle pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-body-xs-medium">{t("wiki_links.work_items")}</h3>
        {canEdit && (
          <Button
            size="xs"
            stretch="auto"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setFailed(false);
              setPicking(true);
            }}
            label={t("common.add_work_item")}
          />
        )}
      </div>
      {failed && !picking && <p role="alert">{t("common.something_went_wrong")}</p>}
      {list.error ? (
        <p role="alert">{t("common.something_went_wrong")}</p>
      ) : (
        <>
          <ul className="space-y-2">
            {Array.from(rows.values(), (row) => (
              <li key={row.issue_id} className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link
                    prefetch={false}
                    className="block truncate text-body-xs-regular hover:underline"
                    href={`/${slug}/projects/${row.project_id}/issues/${row.issue_id}/`}
                  >
                    {row.identifier} {row.title}
                  </Link>
                  <p className="text-caption-sm-regular text-tertiary">
                    {row.sources.map((source) => t(`wiki_links.sources.${source}`)).join(" · ")}
                  </p>
                </div>
                {canEdit && row.sources.some((source) => source !== "embed") && (
                  <Button
                    variant="ghost"
                    size="xs"
                    stretch="auto"
                    label={t("wiki_links.unlink")}
                    disabled={busy}
                    onClick={() => void mutateLink(row.issue_id, true, row.project_id)}
                  />
                )}
              </li>
            ))}
          </ul>
          {!list.isLoading && rows.size === 0 && (
            <p className="text-caption-sm-regular text-tertiary">{t("wiki_links.empty_work_items")}</p>
          )}
          {list.data?.at(-1)?.next_cursor && (
            <Button
              variant="secondary"
              size="xs"
              stretch="auto"
              disabled={list.isValidating}
              label={t("common.load_more")}
              onClick={() => void list.setSize((n) => n + 1)}
            />
          )}
        </>
      )}
      {picking && canEdit && (
        <PageLinkDialog title={t("common.add_work_item")} busy={busy} close={() => setPicking(false)}>
          {failed && <p role="alert">{t("common.something_went_wrong")}</p>}
          <PageLinkTargetPicker
            workspaceSlug={slug}
            kind="issue"
            disabled={busy}
            onSelect={(id, projectId) => void mutateLink(id, false, projectId)}
          />
        </PageLinkDialog>
      )}
    </section>
  );
}

export function revalidatePageWorkItemLinks(
  mutate: ReturnType<typeof useSWRConfig>["mutate"],
  slug: string,
  pageId: string,
  userId: string
) {
  return mutate(unstable_serialize(cursorKey<TPageWorkItemLink>(["PAGE_WORK_ITEM_LINKS", slug, pageId, userId], true)));
}

export function revalidateWorkItemPageLinks(
  mutate: ReturnType<typeof useSWRConfig>["mutate"],
  slug: string,
  projectId: string,
  issueId: string,
  userId: string
) {
  return mutate(
    unstable_serialize(cursorKey<TWorkItemPageLink>(["WORK_ITEM_PAGE_LINKS", slug, projectId, issueId, userId], true))
  );
}

export const WorkItemPageLinks = observer(function WorkItemPageLinks({
  workspaceSlug,
  projectId,
  issueId,
}: {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
}) {
  const { t } = useTranslation();
  const { data: user } = useUser();
  const list = useSWRInfinite<TWikiCursorPage<TWorkItemPageLink>>(
    cursorKey<TWorkItemPageLink>(
      ["WORK_ITEM_PAGE_LINKS", workspaceSlug, projectId, issueId, user?.id ?? ""],
      Boolean(user?.id)
    ),
    (key) => workspaceWikiService.listWorkItemPageLinks(workspaceSlug, projectId, issueId, key.at(-1) ?? undefined),
    linkOptions
  );
  // Do not show stale pages while handling a denied/failed revalidation.
  const rows = list.error
    ? []
    : Array.from(new Map(list.data?.flatMap(({ results }) => results.map((row) => [row.id, row] as const))).values());
  if (rows.length === 0) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-body-sm-medium">{t("wiki_links.pages")}</h3>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row.id}>
            <Link
              prefetch={false}
              className="text-body-xs-regular hover:underline"
              href={`/${workspaceSlug}/wiki/${row.id}/`}
            >
              {row.name || t("wiki_collections.list.untitled")}
            </Link>
            <p className="text-caption-sm-regular text-tertiary">
              {row.sources.map((source) => t(`wiki_links.sources.${source}`)).join(" · ")}
            </p>
          </li>
        ))}
      </ul>
      {list.data?.at(-1)?.next_cursor && (
        <Button
          variant="secondary"
          size="xs"
          stretch="auto"
          disabled={list.isValidating}
          label={t("common.load_more")}
          onClick={() => void list.setSize((n) => n + 1)}
        />
      )}
    </section>
  );
});
