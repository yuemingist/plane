/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Editor, Range } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import type { TEmbedRefKind } from "@/types";
import { canWriteSchemaV2 } from "../schema-v2";

/** Keep the invocation range anchored while a target is picked/registered. Never overwrite concurrent edits. */
export async function insertRegisteredEmbed(
  editor: Editor,
  range: Range,
  kind: TEmbedRefKind,
  register: () => Promise<{ ref_id: string; kind: TEmbedRefKind } | null>
) {
  if (!canWriteSchemaV2(editor)) return;
  let { from, to } = range;
  const original = editor.state.doc.slice(from, to);
  let valid = true;
  const map = ({ transaction }: { transaction: Transaction }) => {
    const start = transaction.mapping.mapResult(from, 1);
    const end = transaction.mapping.mapResult(to, -1);
    valid &&= !start.deleted && !end.deleted && start.pos < end.pos;
    from = start.pos;
    to = end.pos;
  };
  editor.on("transaction", map);
  try {
    const ref = await register();
    if (!ref || ref.kind !== kind || !valid || !canWriteSchemaV2(editor)) return;
    const current = editor.state.doc.slice(from, to);
    if (!original.eq(current)) return;
    const chain = editor.chain().focus().deleteRange({ from, to });
    if (kind === "page") chain.insertOpaquePageEmbed({ ref_id: ref.ref_id, pos: from }).run();
    else chain.insertOpaqueWorkItemEmbed({ ref_id: ref.ref_id, pos: from }).run();
  } finally {
    editor.off("transaction", map);
  }
}
