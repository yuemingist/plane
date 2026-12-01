/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import {
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuContent,
  MenuSubmenuTrigger,
} from "@makeplane/propel/components/menu";
import { ISSUE_ORDER_BY_OPTIONS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { IIssueProperty, TIssueOrderByOptions } from "@plane/types";
// local imports
import { DisplayFilterCurrentValue } from "./current-value";
import {
  MANUAL_ORDER_BY,
  buildCustomPropertyOrderKey,
  getCustomPropertyIdFromOrderBy,
  getOrderByField,
  getSortableBoundProperties,
  isDescendingOrderBy,
  resolveOrderByDirectionChange,
  resolveOrderByFieldChange,
} from "./order-by.utils";

type Props = {
  selectedOrderBy: TIssueOrderByOptions | undefined;
  handleUpdate: (val: TIssueOrderByOptions) => void;
  orderByOptions: TIssueOrderByOptions[];
  customProperties?: IIssueProperty[];
};

export const FilterOrderBy = observer(function FilterOrderBy(props: Props) {
  const { selectedOrderBy, handleUpdate, orderByOptions, customProperties } = props;
  // hooks
  const { t } = useTranslation();

  const activeOrderBy = selectedOrderBy ?? "-created_at";
  const activeField = getOrderByField(activeOrderBy);
  const isDescending = isDescendingOrderBy(activeOrderBy);
  const isManual = activeOrderBy === MANUAL_ORDER_BY;

  const options = ISSUE_ORDER_BY_OPTIONS.filter((option) => orderByOptions.includes(option.key));
  const sortableCustomProperties = getSortableBoundProperties(customProperties);
  const allowedFields = new Set([
    ...options.map((option) => getOrderByField(option.key)),
    ...sortableCustomProperties.map((property) => buildCustomPropertyOrderKey(property.id, "asc")),
  ]);

  const selectedStandardOption = options.find((option) => getOrderByField(option.key) === activeField);
  const activeCustomPropertyId = getCustomPropertyIdFromOrderBy(activeOrderBy);
  const selectedCustomProperty = activeCustomPropertyId
    ? sortableCustomProperties.find((property) => property.id === activeCustomPropertyId)
    : undefined;

  const currentLabel = selectedStandardOption
    ? t(selectedStandardOption.titleTranslationKey)
    : selectedCustomProperty?.name;

  const handleFieldChange = (field: string) => {
    const nextOrder = resolveOrderByFieldChange(selectedOrderBy, field, allowedFields);
    if (nextOrder) handleUpdate(nextOrder);
  };

  const handleDirectionChange = (direction: string) => {
    handleUpdate(resolveOrderByDirectionChange(activeField, direction === "desc" ? "desc" : "asc"));
  };

  return (
    <MenuSubmenu>
      <MenuSubmenuTrigger
        label={t("common.order_by.label")}
        trailing={currentLabel ? <DisplayFilterCurrentValue>{currentLabel}</DisplayFilterCurrentValue> : undefined}
      />
      <MenuSubmenuContent>
        <MenuRadioGroup value={activeField} onValueChange={(value: string) => handleFieldChange(value)}>
          {options.map((orderBy) => (
            <MenuRadioItem
              key={orderBy.key}
              value={getOrderByField(orderBy.key)}
              label={t(orderBy.titleTranslationKey)}
            />
          ))}
          {sortableCustomProperties.length > 0 && (
            <>
              <MenuSeparator />
              <div className="px-2 py-1 text-caption-sm-medium text-tertiary">
                {t("common.order_by.custom_properties")}
              </div>
              {sortableCustomProperties.map((property) => (
                <MenuRadioItem
                  key={property.id}
                  value={buildCustomPropertyOrderKey(property.id, "asc")}
                  label={property.name}
                />
              ))}
            </>
          )}
        </MenuRadioGroup>
        {!isManual && (
          <>
            <MenuSeparator />
            <MenuRadioGroup
              value={isDescending ? "desc" : "asc"}
              onValueChange={(value: string) => handleDirectionChange(value)}
            >
              <MenuRadioItem value="asc" label={t("common.order_by.asc")} />
              <MenuRadioItem value="desc" label={t("common.order_by.desc")} />
            </MenuRadioGroup>
          </>
        )}
      </MenuSubmenuContent>
    </MenuSubmenu>
  );
});
