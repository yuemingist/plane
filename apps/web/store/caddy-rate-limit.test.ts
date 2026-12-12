/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe.each(["web", "admin"])("%s chunk burst protection", (app) => {
  it("excludes both immutable asset prefixes from the navigation zone before SPA rewriting", () => {
    const config = readFileSync(resolve(process.cwd(), `../${app}/caddy/Caddyfile`), "utf8");
    expect(config).toContain("order rate_limit before rewrite");
    expect(config).toMatch(
      /zone navigation\s*\{\s*match\s*\{\s*not path \/assets\/\* \/god-mode\/assets\/\*\s*\}\s*key \{client_ip\}\s*events 600\s*window 1m\s*\}/
    );
    expect(config.match(/\bzone\s/g)).toHaveLength(1);
  });
});
