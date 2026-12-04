/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { SCHEMA_V2_COMMANDS } from "@/extensions/schema-v2";

export type TExtensions =
  | "ai"
  | "collaboration-cursor"
  | "slash-commands"
  | "enter-key"
  | "image"
  | (typeof SCHEMA_V2_COMMANDS)[number];
