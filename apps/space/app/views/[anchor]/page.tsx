/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { PublishedViewRoot } from "@/components/views/published";
import type { Route } from "./+types/page";

export default function PublishedViewPage({ params }: Route.ComponentProps) {
  return <PublishedViewRoot anchor={params.anchor} />;
}
