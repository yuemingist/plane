/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { canWriteSchemaV2 } from "@/extensions/schema-v2";

/** Node views stay mounted as the editing policy changes. Observe the editor's policy transaction. */
export function useSchemaV2Editable(editor: Editor): boolean {
  return useEditorState({ editor, selector: ({ editor: current }) => canWriteSchemaV2(current) });
}
