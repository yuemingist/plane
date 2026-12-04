/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useRef, useState } from "react";
import { useTranslation } from "@plane/i18n";
import type { TPageEmbedRef, TPageEmbedRefKind } from "@plane/types";
import { PageLinkDialog } from "./link-dialog";
import { PageLinkTargetPicker } from "./target-picker";

export function EmbedPickerDialog({
  workspaceSlug,
  pageId,
  kind,
  close,
  register,
}: {
  workspaceSlug: string;
  pageId: string;
  kind: TPageEmbedRefKind;
  close: (result: TPageEmbedRef | null) => void;
  register: (kind: TPageEmbedRefKind, id: string) => Promise<TPageEmbedRef | null>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const onSelect = async (id: string) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const result = await register(kind, id);
      if (result) close(result);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <PageLinkDialog
      title={t(kind === "page" ? "wiki_links.embed_page" : "wiki_links.embed_work_item")}
      busy={busy}
      close={() => close(null)}
    >
      {failed && <p role="alert">{t("wiki_links.unavailable")}</p>}
      <PageLinkTargetPicker
        workspaceSlug={workspaceSlug}
        kind={kind}
        sourceId={pageId}
        disabled={busy}
        onSelect={(id) => void onSelect(id)}
      />
    </PageLinkDialog>
  );
}
