/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { HocuspocusProviderWebsocket } from "@hocuspocus/provider";

/** A protocol-2 socket gets exactly one attempt and never replays a redeemed ticket. */
export class SingleUsePageSocket extends HocuspocusProviderWebsocket {
  private started = false;
  private stopped = false;

  constructor(url: string) {
    super({
      url,
      autoConnect: false,
      maxAttempts: 1,
      // Runs before Hocuspocus' built-in close handler (which can schedule reconnect).
      onClose: () => {
        this.shouldConnect = false;
      },
    });
  }

  override async connect() {
    if (this.started || this.stopped) return;
    this.started = true;
    await super.connect();
  }

  override destroy() {
    if (this.stopped) return;
    this.stopped = true;
    this.shouldConnect = false;
    this.rejectConnectionAttempt();
    super.destroy();
  }
}
