/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { Avatar } from "@makeplane/propel/components/avatar";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { deduplicatePresenceByUser, sanitizePresenceColor } from "@plane/editor";
import { useTranslation } from "@plane/i18n";
import { getFileURL } from "@plane/utils";
import type { TPageInstance } from "@/store/pages/base-page";

const MAX_VISIBLE_AVATARS = 4;

type Props = {
  page: TPageInstance;
};

export const PageOnlinePresence = observer(function PageOnlinePresence({ page }: Props) {
  const { t } = useTranslation();
  const entries = deduplicatePresenceByUser(page.editor.onlinePresence ?? []);

  if (entries.length === 0) return null;

  const visible = entries.slice(0, MAX_VISIBLE_AVATARS);
  const overflowCount = entries.length - visible.length;

  return (
    <div
      className="flex items-center gap-1 pr-1"
      data-testid="page-online-presence"
      aria-label={t("wiki_presence.online_count", { count: entries.length })}
    >
      <div className="flex -space-x-1.5">
        {visible.map((entry) => {
          const color = sanitizePresenceColor(entry.user.color);
          const roleLabel = entry.mode === "viewer" ? t("wiki_acl.roles.viewer") : t("wiki_acl.roles.editor");
          const avatarSrc = entry.user.avatar_url ? getFileURL(entry.user.avatar_url) : undefined;
          return (
            <Tooltip key={entry.user.id} label={`${entry.user.name} (${roleLabel})`} side="bottom">
              <div
                className="ring-surface-1 relative rounded-full ring-2"
                style={{ boxShadow: `0 0 0 1.5px ${color}` }}
                data-presence-user-id={entry.user.id}
                data-presence-mode={entry.mode}
              >
                <Avatar
                  alt={entry.user.name}
                  fallback={entry.user.name?.[0]?.toUpperCase() ?? "?"}
                  src={avatarSrc}
                  size="sm"
                />
                {entry.mode === "viewer" && (
                  <span className="sr-only" aria-label={`${entry.user.name} ${t("wiki_presence.viewer_badge")}`}>
                    {t("wiki_presence.viewer_badge")}
                  </span>
                )}
              </div>
            </Tooltip>
          );
        })}
      </div>
      {overflowCount > 0 && (
        <span className="rounded-full bg-layer-2 px-1.5 py-0.5 text-caption-sm-medium text-secondary">
          +{overflowCount}
        </span>
      )}
    </div>
  );
});
