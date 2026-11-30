/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import type { IIssueProperty, IUserLite, TFilterProperty } from "@plane/types";
import { COLLECTION_OPERATOR, CORE_SCALAR_OPERATORS, EQUALITY_OPERATOR, FILTER_FIELD_TYPE } from "@plane/types";
// local imports
import type { IFilterIconConfig, TCreateFilterConfig, TCreateFilterConfigParams } from "../../../rich-filters";
import {
  createFilterConfig,
  createOperatorConfigEntry,
  getDatePickerConfig,
  getMultiSelectConfig,
  getSingleSelectConfig,
} from "../../../rich-filters";

/**
 * 自定义属性筛选（段 4 属性贯穿）：按属性类型分派控件与操作符。
 * 支持下拉、成员、日期、布尔、文本与数值。URL 和富文本不支持筛选。
 */

export type TCreateCustomPropertyFilterParams = TCreateFilterConfigParams &
  IFilterIconConfig & {
    property: IIssueProperty;
    propertyDisplayName: string;
    members?: IUserLite[];
  };

type TOptionItem = { id: string; name: string };

/**
 * Get the custom property filter config
 * @param key - The filter key（`customproperty_<属性id>`）
 * @returns A function that takes parameters and returns the filter config
 */
export const getCustomPropertyFilterConfig =
  <P extends TFilterProperty>(key: P): TCreateFilterConfig<P, TCreateCustomPropertyFilterParams> =>
  (params: TCreateCustomPropertyFilterParams) => {
    const { property } = params;
    const settings = (property.settings ?? {}) as { is_multi?: boolean; options?: TOptionItem[] };

    // 下拉属性（单选/多选）：选项多选（in）
    if (property.property_type === "option") {
      const options = (settings.options ?? []).map((option) => ({ id: option.id, name: option.name }));
      return createFilterConfig<P>({
        id: key,
        label: params.propertyDisplayName,
        ...params,
        icon: params.filterIcon,
        supportedOperatorConfigsMap: new Map([
          createOperatorConfigEntry(COLLECTION_OPERATOR.IN, params, (updatedParams) =>
            getMultiSelectConfig<TOptionItem, string, undefined>(
              {
                items: options,
                getId: (option) => option.id,
                getLabel: (option) => option.name,
                getValue: (option) => option.id,
              },
              {
                singleValueOperator: EQUALITY_OPERATOR.EXACT,
                ...updatedParams,
              }
            )
          ),
        ]),
      });
    }

    // 成员属性：成员多选（exact）
    if (property.property_type === "member") {
      return createFilterConfig<P>({
        id: key,
        label: params.propertyDisplayName,
        ...params,
        isEnabled: params.isEnabled && !!params.members,
        icon: params.filterIcon,
        supportedOperatorConfigsMap: new Map([
          createOperatorConfigEntry(EQUALITY_OPERATOR.EXACT, params, (updatedParams) =>
            getMultiSelectConfig<IUserLite, string, undefined>(
              {
                items: params.members ?? [],
                getId: (member) => member.id,
                getLabel: (member) => member.display_name,
                getValue: (member) => member.id,
              },
              {
                singleValueOperator: EQUALITY_OPERATOR.EXACT,
                ...updatedParams,
              }
            )
          ),
        ]),
      });
    }

    // 日期属性：日期选择（exact，range 裁剪不做）
    if (property.property_type === "date") {
      return createFilterConfig<P>({
        id: key,
        label: params.propertyDisplayName,
        ...params,
        allowMultipleFilters: true,
        icon: params.filterIcon,
        supportedOperatorConfigsMap: new Map([
          createOperatorConfigEntry(EQUALITY_OPERATOR.EXACT, params, (updatedParams) =>
            getDatePickerConfig(updatedParams)
          ),
        ]),
      });
    }

    // 布尔属性：是/否单选（exact）
    if (property.property_type === "boolean") {
      return createFilterConfig<P>({
        id: key,
        label: params.propertyDisplayName,
        ...params,
        icon: params.filterIcon,
        supportedOperatorConfigsMap: new Map([
          createOperatorConfigEntry(EQUALITY_OPERATOR.EXACT, params, (updatedParams) =>
            getSingleSelectConfig<TOptionItem, string, undefined>(
              {
                items: [
                  { id: "true", name: "true" },
                  { id: "false", name: "false" },
                ],
                getId: (option) => option.id,
                getLabel: (option) => option.name,
                getValue: (option) => option.id,
              },
              {
                ...updatedParams,
              }
            )
          ),
        ]),
      });
    }

    if (property.property_type === "text") {
      return createFilterConfig<P>({
        id: key,
        label: params.propertyDisplayName,
        ...params,
        icon: params.filterIcon,
        supportedOperatorConfigsMap: new Map([
          createOperatorConfigEntry(CORE_SCALAR_OPERATORS.CONTAINS, params, (updatedParams) => ({
            type: FILTER_FIELD_TYPE.TEXT,
            ...updatedParams,
          })),
        ]),
      });
    }

    if (property.property_type === "decimal") {
      const operators = [CORE_SCALAR_OPERATORS.EQ, CORE_SCALAR_OPERATORS.GT, CORE_SCALAR_OPERATORS.LT];
      return createFilterConfig<P>({
        id: key,
        label: params.propertyDisplayName,
        ...params,
        allowMultipleFilters: true,
        icon: params.filterIcon,
        supportedOperatorConfigsMap: new Map(
          operators.map((operator) =>
            createOperatorConfigEntry(operator, params, (updatedParams) => ({
              type: FILTER_FIELD_TYPE.NUMBER,
              ...updatedParams,
            }))
          )
        ),
      });
    }

    // URL and rich text are not filterable.
    return createFilterConfig<P>({
      id: key,
      label: params.propertyDisplayName,
      ...params,
      isEnabled: false,
      icon: params.filterIcon,
      supportedOperatorConfigsMap: new Map(),
    });
  };
