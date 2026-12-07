/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { Badge } from "@makeplane/propel/components/badge";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { AppearanceOutline, MoonOutline, ReadOnlyOutline } from "@makeplane/propel/icons";
import type { IPublishedViewMeta } from "@/services/published-view.service";
import { formatPublishedDateTime } from "./filters";
import type { IPublishedViewStrings } from "./locales";

type Props = {
  meta: IPublishedViewMeta;
  strings: IPublishedViewStrings;
};

export function PublishedViewHeader({ meta, strings }: Props) {
  const { setTheme, resolvedTheme } = useTheme();
  const [currentTheme, setCurrentTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    if (resolvedTheme === "dark" || resolvedTheme === "light") {
      setCurrentTheme(resolvedTheme);
    }
  }, [resolvedTheme]);

  const handleToggleTheme = () => {
    setTheme(currentTheme === "light" ? "dark" : "light");
  };

  const formattedPublishedAt = formatPublishedDateTime(meta.published_at);
  const viewTitle = meta.name.trim() || strings.untitledView;

  return (
    <header className="border-b border-subtle-1 bg-surface-1">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-2.5">
          {meta.project_identifier && (
            <span
              data-testid="published-view-project-identifier"
              className="font-mono inline-flex shrink-0 items-center rounded-sm border border-subtle bg-layer-2 px-2 py-0.5 text-caption-sm-semibold text-secondary uppercase"
            >
              {meta.project_identifier}
            </span>
          )}
          <h1
            data-testid="published-view-title"
            className="min-w-0 text-body-md-semibold break-words text-primary sm:text-h6-semibold"
          >
            {viewTitle}
          </h1>
          <Badge
            data-testid="published-view-readonly-badge"
            variant="neutral"
            size="sm"
            startIcon={<ReadOnlyOutline className="size-3.5" />}
            label={strings.readOnlyBadge}
          />
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          {formattedPublishedAt && (
            <span
              data-testid="published-view-published-at"
              className="text-caption-sm-regular text-tertiary"
              title={meta.published_at ?? undefined}
            >
              {strings.publishedAtPrefix} {formattedPublishedAt}
            </span>
          )}
          <IconButton
            size="md"
            variant="ghost"
            data-testid="published-view-theme-toggle"
            aria-label={currentTheme === "light" ? strings.switchToDarkTheme : strings.switchToLightTheme}
            onClick={handleToggleTheme}
            icon={<Icon icon={currentTheme === "light" ? MoonOutline : AppearanceOutline} />}
          />
        </div>
      </div>
    </header>
  );
}
