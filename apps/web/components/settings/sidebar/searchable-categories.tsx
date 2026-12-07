/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type React from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { IconGlyph } from "@makeplane/propel/components/icon";
import { CloseOutline, SearchOutline } from "@makeplane/propel/icons";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { InputField } from "@makeplane/propel/components/input-field";
import { List } from "@makeplane/propel/components/list";
import { ScrollArea } from "@makeplane/propel/components/scroll-area";
import { useTranslation } from "@plane/i18n";
import type { ISvgIcons } from "@plane/blocks/icons";
import { cn } from "@plane/utils";
// helpers
import { ensureTrailingSlash } from "@/app/compat/next/helper";
// hooks
import { useAppRouter } from "@/hooks/use-app-router";
// local imports
import { SettingsSidebarItem } from "./item";
import { filterSettingsCategories, normalizeSettingsSearchText, type TSettingsSearchScope } from "./search-config";
import { SettingsSidebarSectionHeading } from "./section-heading";

export type TSettingsSearchableItem = {
  key: string;
  i18n_label: string;
  isActive: boolean;
} & ({ as: "link"; href: string } | { as: "button"; onClick: () => void }) &
  (
    | {
        icon: IconGlyph | React.FC<ISvgIcons>;
      }
    | { iconNode: React.ReactElement }
  );

export type TSettingsSearchableCategory<TItem extends TSettingsSearchableItem = TSettingsSearchableItem> = {
  category: string;
  label: string;
  items: TItem[];
};

type Props = {
  categories: readonly TSettingsSearchableCategory[];
  scope: TSettingsSearchScope;
  resetKey?: string;
  searchContainerClassName?: string;
  contentClassName?: string;
  categoryClassName?: string;
  footer?: React.ReactNode;
};

/**
 * Reusable searchable category list for settings sidebars.
 * Expects `categories` to be pre-filtered by the caller's permission checks.
 */
export function SettingsSidebarSearchableCategories(props: Props) {
  const { categories, scope, resetKey, searchContainerClassName, contentClassName, categoryClassName, footer } = props;

  // router
  const router = useAppRouter();
  // translation
  const { t } = useTranslation();
  // ids & refs
  const idPrefix = useId();
  const listContainerId = `${idPrefix}-list`;
  const inputRef = useRef<HTMLInputElement>(null);

  // state
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [prevResetKey, setPrevResetKey] = useState(resetKey);

  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    setSearchQuery("");
    setHighlightedIndex(-1);
  }

  const normalizedQuery = normalizeSettingsSearchText(searchQuery);
  const isSearching = normalizedQuery.length > 0;

  const filteredCategories = useMemo(
    () =>
      filterSettingsCategories({
        categories,
        query: searchQuery,
        t,
        scope,
      }),
    [categories, searchQuery, t, scope]
  );

  const flatVisibleItems = useMemo(
    () => filteredCategories.flatMap((category) => category.items),
    [filteredCategories]
  );

  const effectiveHighlightedIndex =
    highlightedIndex >= 0 && highlightedIndex < flatVisibleItems.length
      ? highlightedIndex
      : isSearching && flatVisibleItems.length > 0
        ? 0
        : -1;

  const highlightedItem = effectiveHighlightedIndex >= 0 ? flatVisibleItems[effectiveHighlightedIndex] : undefined;
  const highlightedItemId = highlightedItem ? `${idPrefix}-item-${highlightedItem.key}` : undefined;

  useEffect(() => {
    if (!highlightedItemId) return;
    document.getElementById(highlightedItemId)?.scrollIntoView?.({ block: "nearest" });
  }, [highlightedItemId]);

  const handleClearSearch = useCallback(() => {
    setSearchQuery("");
    setHighlightedIndex(-1);
    inputRef.current?.focus();
  }, []);

  const handleQueryChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const nextValue = e.target.value;
      setSearchQuery(nextValue);

      const nextNormalized = normalizeSettingsSearchText(nextValue);
      if (!nextNormalized) {
        setHighlightedIndex(-1);
        return;
      }

      const nextFiltered = filterSettingsCategories({
        categories,
        query: nextValue,
        t,
        scope,
      });
      const hasMatches = nextFiltered.some((category) => category.items.length > 0);
      setHighlightedIndex(hasMatches ? 0 : -1);
    },
    [categories, scope, t]
  );

  const handleSelectItem = useCallback(
    (item: TSettingsSearchableItem) => {
      if (item.as === "button") {
        item.onClick();
        return;
      }
      router.push(ensureTrailingSlash(item.href));
    },
    [router]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing) return;

      // Never intercept global Power K (Cmd+K / Ctrl+K)
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        return;
      }

      if (e.key === "ArrowDown") {
        if (flatVisibleItems.length === 0) return;
        e.preventDefault();
        setHighlightedIndex((prev) => (prev < 0 || prev >= flatVisibleItems.length - 1 ? 0 : prev + 1));
        return;
      }

      if (e.key === "ArrowUp") {
        if (flatVisibleItems.length === 0) return;
        e.preventDefault();
        setHighlightedIndex((prev) =>
          prev <= 0 || prev >= flatVisibleItems.length ? flatVisibleItems.length - 1 : prev - 1
        );
        return;
      }

      if (e.key === "Enter") {
        if (highlightedItem) {
          e.preventDefault();
          handleSelectItem(highlightedItem);
        }
        return;
      }

      if (e.key === "Escape") {
        if (searchQuery !== "" || effectiveHighlightedIndex !== -1) {
          e.preventDefault();
          e.stopPropagation();
          setSearchQuery("");
          setHighlightedIndex(-1);
        }
      }
    },
    [effectiveHighlightedIndex, flatVisibleItems.length, handleSelectItem, highlightedItem, searchQuery]
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={cn("shrink-0 px-3 pt-2 pb-1.5", searchContainerClassName)}>
        <InputField
          ref={inputRef}
          type="text"
          size="lg"
          orientation="vertical"
          value={searchQuery}
          onChange={handleQueryChange}
          onKeyDown={handleKeyDown}
          placeholder={t("settings_search.placeholder")}
          aria-label={t("settings_search.aria_label")}
          aria-controls={listContainerId}
          aria-activedescendant={highlightedItemId}
          autoComplete="off"
          spellCheck={false}
          startIcon={<Icon icon={SearchOutline} tint="tertiary" />}
          endIcon={
            searchQuery ? (
              <IconButton
                variant="ghost"
                size="xs"
                showTooltip={false}
                icon={<Icon icon={CloseOutline} size="xs" />}
                aria-label={t("settings_search.clear_aria_label")}
                onClick={handleClearSearch}
              />
            ) : undefined
          }
        />
      </div>

      <ScrollArea orientation="vertical" size="sm">
        <div
          id={listContainerId}
          className={cn("mt-1 flex flex-col divide-y divide-subtle px-3 pb-2", contentClassName)}
        >
          {isSearching && filteredCategories.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center gap-2.5 rounded-lg border border-dashed border-subtle bg-layer-1/50 px-3 py-6 text-center"
              role="status"
              aria-live="polite"
            >
              <Icon icon={SearchOutline} size="md" tint="tertiary" />
              <p className="text-body-xs-medium text-secondary">{t("settings_search.empty_title")}</p>
              <Button
                variant="secondary"
                size="sm"
                stretch="auto"
                label={t("settings_search.clear_button")}
                onClick={handleClearSearch}
              />
            </div>
          ) : (
            filteredCategories.map((category) => (
              <div key={category.category} className={cn("shrink-0 py-3 first:pt-0 last:pb-0", categoryClassName)}>
                <SettingsSidebarSectionHeading>{t(category.label)}</SettingsSidebarSectionHeading>
                <List gap="px" role="toolbar" aria-label={t(category.label)}>
                  {category.items.map((item) => {
                    const itemId = `${idPrefix}-item-${item.key}`;
                    const isHighlighted = highlightedItem?.key === item.key;

                    return item.as === "button" ? (
                      <SettingsSidebarItem
                        key={item.key}
                        id={itemId}
                        as="button"
                        onClick={item.onClick}
                        isActive={item.isActive}
                        isHighlighted={isHighlighted}
                        label={t(item.i18n_label)}
                        {...("iconNode" in item ? { iconNode: item.iconNode } : { icon: item.icon })}
                      />
                    ) : (
                      <SettingsSidebarItem
                        key={item.key}
                        id={itemId}
                        as="link"
                        href={item.href}
                        isActive={item.isActive}
                        isHighlighted={isHighlighted}
                        label={t(item.i18n_label)}
                        {...("iconNode" in item ? { iconNode: item.iconNode } : { icon: item.icon })}
                      />
                    );
                  })}
                </List>
              </div>
            ))
          )}
          {!isSearching && footer}
        </div>
      </ScrollArea>
    </div>
  );
}
