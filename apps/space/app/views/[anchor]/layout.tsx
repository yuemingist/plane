/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Outlet } from "react-router";
import type { Route } from "./+types/layout";

export const handle = {
  bypassInstanceProvider: true,
};

export const headers: Route.HeadersFunction = ({ parentHeaders }) => {
  const merged = new Headers(parentHeaders);
  merged.set("Cache-Control", "no-store");
  merged.set("Referrer-Policy", "no-referrer");
  merged.set("X-Robots-Tag", "noindex, nofollow");
  return merged;
};

export const meta: Route.MetaFunction = () => [
  { title: "Published View | Plane" },
  { name: "robots", content: "noindex, nofollow" },
  { name: "referrer", content: "no-referrer" },
];

export default function PublishedViewLayout() {
  return <Outlet />;
}
