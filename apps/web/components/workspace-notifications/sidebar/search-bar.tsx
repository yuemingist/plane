/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { useTranslation } from "@plane/i18n";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { InputField } from "@makeplane/propel/components/input-field";
import { CloseOutline, SearchOutline } from "@makeplane/propel/icons";
// hooks
import { useWorkspaceNotifications } from "@/hooks/store/notifications";

const SEARCH_DEBOUNCE_MS = 300;

type TNotificationSearchBarProps = {
  workspaceSlug: string;
};

export const NotificationSearchBar = observer(function NotificationSearchBar(props: TNotificationSearchBarProps) {
  const { workspaceSlug } = props;
  const { t } = useTranslation();
  const { searchQuery, isSearchInputOpen, setSearchQuery, setSearchInputOpen } = useWorkspaceNotifications();

  const [inputValue, setInputValue] = useState(searchQuery);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isVisible = isSearchInputOpen || searchQuery.length > 0;

  const clearTimer = () => {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  };

  // Keep local draft synced when searchQuery changes externally (e.g. clear button or workspace switch)
  useEffect(() => {
    clearTimer();
    setInputValue(searchQuery);
  }, [searchQuery, workspaceSlug]);

  // Cancel any pending debounce timer on unmount or workspace switch
  useEffect(() => () => clearTimer(), [workspaceSlug]);

  // Auto-focus when expanded
  useEffect(() => {
    if (isSearchInputOpen) {
      inputRef.current?.focus();
    }
  }, [isSearchInputOpen]);

  const handleChange = (value: string) => {
    setInputValue(value);
    clearTimer();
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      setSearchQuery(value);
    }, SEARCH_DEBOUNCE_MS);
  };

  const handleClear = (closeInput = false) => {
    clearTimer();
    setInputValue("");
    if (searchQuery !== "") {
      setSearchQuery("");
    }
    if (closeInput) {
      setSearchInputOpen(false);
    } else {
      inputRef.current?.focus();
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      handleClear(true);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      clearTimer();
      setSearchQuery(inputValue);
    }
  };

  if (!isVisible) return null;

  return (
    <div className="border-b border-subtle px-5 py-2 transition-all">
      <InputField
        ref={inputRef}
        type="text"
        size="md"
        orientation="vertical"
        value={inputValue}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t("notification.search.placeholder")}
        aria-label={t("notification.search.label")}
        autoComplete="off"
        spellCheck={false}
        startIcon={<Icon icon={SearchOutline} tint="tertiary" />}
        endIcon={
          <IconButton
            variant="ghost"
            size="sm"
            icon={<Icon icon={CloseOutline} />}
            aria-label={t("notification.search.clear")}
            onClick={() => handleClear(inputValue === "")}
          />
        }
      />
    </div>
  );
});
