/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Request, Response } from "express";
import { Controller, Get } from "@plane/decorators";
import { env } from "@/env";
import { pageProtocol } from "@/lib/page-protocol";

@Controller("/health")
export class HealthController {
  @Get("/")
  async healthCheck(_req: Request, res: Response) {
    const ready = pageProtocol.isReady();
    res.status(ready ? 200 : 503).json({
      status: ready ? "OK" : "Page collaboration unavailable",
      timestamp: new Date().toISOString(),
      version: env.APP_VERSION,
    });
  }
}
