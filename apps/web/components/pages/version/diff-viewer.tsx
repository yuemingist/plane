/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { Avatar } from "@makeplane/propel/components/avatar";
import { Badge } from "@makeplane/propel/components/badge";
import { Banner } from "@makeplane/propel/components/banner";
import { useTranslation } from "@plane/i18n";
import type {
  TPageAttributionState,
  TWikiActorSummary,
  TWikiVersionDiffChange,
  TWikiVersionDiffResponse,
} from "@plane/types";
import { cn, getFileURL, renderFormattedDate, renderFormattedTime } from "@plane/utils";

type Props = {
  diff: TWikiVersionDiffResponse;
};

function ContributorSummary({
  contributors,
  attributionState,
}: {
  contributors: TWikiActorSummary[];
  attributionState: TPageAttributionState;
}) {
  const { t } = useTranslation();

  if (attributionState === "legacy_unknown" && contributors.length === 0) {
    return <Badge size="sm" variant="neutral" label={t("wiki_versions.attribution_unknown")} />;
  }

  if (contributors.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {contributors.length > 1 && (
        <Badge size="sm" variant="neutral" label={t("wiki_versions.multiple_contributors")} />
      )}
      {contributors.map((actor) => (
        <span
          key={actor.id}
          className="inline-flex items-center gap-1 rounded-full bg-layer-2 px-2 py-0.5 text-caption-sm-regular text-secondary"
        >
          <Avatar
            alt={actor.name}
            fallback={actor.name?.[0]?.toUpperCase() ?? "?"}
            src={actor.avatar_url ? getFileURL(actor.avatar_url) : undefined}
            size="2xs"
          />
          <span>{actor.name}</span>
        </span>
      ))}
      {attributionState === "legacy_unknown" && (
        <Badge size="sm" variant="neutral" label={t("wiki_versions.attribution_unknown")} />
      )}
    </div>
  );
}

function getOpBadgeConfig(op: TWikiVersionDiffChange["op"]): {
  variant: "neutral" | "success" | "danger" | "warning" | "brand";
  labelKey: string;
} {
  switch (op) {
    case "insert":
      return { variant: "success", labelKey: "wiki_versions.ops.insert" };
    case "delete":
      return { variant: "danger", labelKey: "wiki_versions.ops.delete" };
    case "update":
      return { variant: "warning", labelKey: "wiki_versions.ops.update" };
    case "move":
      return { variant: "brand", labelKey: "wiki_versions.ops.move" };
    default:
      return { variant: "neutral", labelKey: "wiki_versions.ops.keep" };
  }
}

function getUniqueDiffKey(counts: Map<string, number>, base: string): string {
  const occurrence = counts.get(base) ?? 0;
  counts.set(base, occurrence + 1);
  return occurrence === 0 ? base : `${base}#${occurrence}`;
}

export const PageVersionDiffViewer = observer(function PageVersionDiffViewer({ diff }: Props) {
  const { t } = useTranslation();

  const baseTitle =
    diff.base.title === null
      ? t("wiki_versions.untitled_legacy")
      : diff.base.title || t("wiki_collections.list.untitled");
  const headTitle =
    diff.head.title === null
      ? t("wiki_versions.untitled_legacy")
      : diff.head.title || t("wiki_collections.list.untitled");
  const hasTitleChange = diff.base.title !== diff.head.title;

  return (
    <div className="mx-auto flex w-full max-w-[820px] flex-col gap-4 px-5 pb-24">
      {diff.truncated && <Banner placement="inline" variant="warning" title={t("wiki_versions.truncated_notice")} />}
      {diff.mode === "block_only" && (
        <Banner placement="inline" variant="info" title={t("wiki_versions.block_only_notice")} />
      )}

      <div className="rounded-lg border border-subtle bg-layer-1 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="text-caption-md-medium text-tertiary">{t("wiki_versions.comparing_summary")}</p>
            <div className="flex flex-wrap items-center gap-2 text-body-xs-regular text-primary">
              <span>
                {renderFormattedDate(diff.base.saved_at)} {renderFormattedTime(diff.base.saved_at)}
              </span>
              <span className="text-tertiary">→</span>
              <span>
                {diff.head.id
                  ? `${renderFormattedDate(diff.head.saved_at)} ${renderFormattedTime(diff.head.saved_at)}`
                  : t("wiki_versions.current_persisted", {
                      time: `${renderFormattedDate(diff.head.saved_at)} ${renderFormattedTime(diff.head.saved_at)}`,
                    })}
              </span>
              {diff.head.revision && <Badge size="sm" variant="neutral" label={diff.head.revision.slice(0, 8)} />}
            </div>
          </div>
          <ContributorSummary contributors={diff.head.contributors} attributionState={diff.head.attribution_state} />
        </div>

        <div className="mt-3 border-t border-subtle pt-3">
          {hasTitleChange ? (
            <div className="flex flex-wrap items-center gap-2 text-h5-semibold">
              <del className="rounded bg-danger-subtle px-1.5 py-0.5 text-danger-primary line-through">{baseTitle}</del>
              <span className="text-tertiary">→</span>
              <ins className="rounded bg-success-subtle px-1.5 py-0.5 text-success-primary no-underline">
                {headTitle}
              </ins>
            </div>
          ) : (
            <h3 className="text-h5-semibold text-primary">{headTitle}</h3>
          )}
        </div>
      </div>

      {diff.changes.length === 0 ? (
        <div className="rounded-lg border border-subtle bg-surface-1 px-4 py-8 text-center text-body-xs-regular text-tertiary">
          {t("wiki_versions.no_changes")}
        </div>
      ) : (
        <div className="space-y-2.5">
          {(() => {
            const seenChanges = new Map<string, number>();
            return diff.changes.map((change) => {
              const { variant, labelKey } = getOpBadgeConfig(change.op);
              const changeKey = getUniqueDiffKey(
                seenChanges,
                `${change.block_id}:${change.op}:${change.base_path?.join(".") ?? ""}:${change.head_path?.join(".") ?? ""}`
              );
              const seenSegments = new Map<string, number>();
              return (
                <div
                  key={changeKey}
                  className={cn("rounded-lg border px-4 py-3 text-body-sm-regular", {
                    "border-subtle bg-surface-1": change.op === "keep",
                    "border-success-subtle bg-success-subtle/15": change.op === "insert",
                    "border-danger-subtle bg-danger-subtle/15": change.op === "delete",
                    "border-warning-subtle bg-warning-subtle/10": change.op === "update",
                    "border-accent-subtle bg-accent-subtle/10": change.op === "move",
                  })}
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge size="sm" variant={variant} label={t(labelKey)} />
                      {change.op === "move" && change.base_path && change.head_path && (
                        <span className="text-caption-sm-regular text-tertiary">
                          {`[${change.base_path.join(".")}] → [${change.head_path.join(".")}]`}
                        </span>
                      )}
                    </div>
                    <ContributorSummary
                      contributors={change.contributors}
                      attributionState={change.attribution_state}
                    />
                  </div>

                  {change.segments && change.segments.length > 0 ? (
                    <p className="leading-6 break-words whitespace-pre-wrap text-primary">
                      {change.segments.map((segment) => {
                        const segmentKey = getUniqueDiffKey(seenSegments, `${segment.op}:${segment.text}`);
                        if (segment.op === "insert") {
                          return (
                            <ins
                              key={segmentKey}
                              className="rounded bg-success-subtle px-0.5 text-success-primary no-underline"
                            >
                              {segment.text}
                            </ins>
                          );
                        }
                        if (segment.op === "delete") {
                          return (
                            <del
                              key={segmentKey}
                              className="rounded bg-danger-subtle px-0.5 text-danger-primary line-through"
                            >
                              {segment.text}
                            </del>
                          );
                        }
                        return <span key={segmentKey}>{segment.text}</span>;
                      })}
                    </p>
                  ) : (
                    <p className="text-caption-md-regular text-secondary">
                      {t("wiki_versions.block_summary", { blockId: change.block_id })}
                    </p>
                  )}
                </div>
              );
            });
          })()}
        </div>
      )}
    </div>
  );
});
