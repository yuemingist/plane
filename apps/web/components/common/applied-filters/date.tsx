/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// icons
import { DATE_BEFORE_FILTER_OPTIONS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
// plane constants
import { RemovableChip } from "@/components/common/removable-chip";
import { getCustomDateFilterLabel, getDateFilterOptionLabel } from "@/helpers/filter-i18n";
// helpers
type Props = {
  editable: boolean | undefined;
  handleRemove: (val: string) => void;
  values: string[];
};

export const AppliedDateFilters = observer(function AppliedDateFilters(props: Props) {
  const { editable, handleRemove, values } = props;
  const { t, currentLocale } = useTranslation();

  const getDateLabel = (value: string): string => {
    const dateDetails = DATE_BEFORE_FILTER_OPTIONS.find((d) => d.value === value);
    if (dateDetails) return getDateFilterOptionLabel(dateDetails.value, dateDetails.name, t);
    return getCustomDateFilterLabel(value, t, currentLocale);
  };

  return (
    <>
      {values.map((date) => {
        const dateLabel = getDateLabel(date);

        return (
          <RemovableChip
            key={date}
            variant="soft"
            label={dateLabel}
            ariaLabel={dateLabel}
            onRemove={editable ? () => handleRemove(date) : undefined}
          />
        );
      })}
    </>
  );
});
