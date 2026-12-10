/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useRef } from "react";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TUserProfile } from "@plane/types";
import { useUserProfile } from "@/hooks/store/user";

type UpdateMessages = {
  successMessage: string;
  errorMessage: string;
};

/**
 * Serializes rapid profile preference updates via ProfileStore and suppresses stale toast notifications.
 */
export function useProfilePreferenceUpdate() {
  const { t } = useTranslation();
  const { updateUserProfile } = useUserProfile();
  const latestSeqRef = useRef(0);

  const commitPreferenceUpdate = useCallback(
    async (payload: Partial<TUserProfile>, messages: UpdateMessages, onError?: () => void): Promise<void> => {
      const seq = latestSeqRef.current + 1;
      latestSeqRef.current = seq;

      try {
        await updateUserProfile(payload);
        if (latestSeqRef.current === seq) {
          setToast({
            type: "success",
            title: t("toast.success"),
            message: messages.successMessage,
          });
        }
      } catch {
        onError?.();
        if (latestSeqRef.current === seq) {
          setToast({
            type: "error",
            title: t("toast.error"),
            message: messages.errorMessage,
          });
        }
      }
    },
    [t, updateUserProfile]
  );

  return { commitPreferenceUpdate };
}
