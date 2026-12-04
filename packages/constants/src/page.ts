/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export enum EPageAccess {
  PUBLIC = 0,
  PRIVATE = 1,
}

export type TCreatePageModal = {
  isOpen: boolean;
  pageAccess?: EPageAccess;
};

export const DEFAULT_CREATE_PAGE_MODAL_DATA: TCreatePageModal = {
  isOpen: false,
  pageAccess: EPageAccess.PUBLIC,
};

export const LIVE_CLOSE_CODES = {
  ACCESS_TEMPORARILY_UNAVAILABLE: 1013,
  FORCE_CLOSE: 4000,
  DOCUMENT_TOO_LARGE: 4001,
  MEMORY_PRESSURE: 4002,
  SECURITY_VIOLATION: 4003,
  ACCESS_REVOKED: 4403,
  ACCESS_RECHECK_REQUIRED: 4409,
} as const;
