# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import copy
from collections import defaultdict

from django.db import models
from django.db.models import Q
from django_filters import FilterSet, filters
from django_filters.widgets import CSVWidget

from plane.db.models import Issue, IssueProperty, IssuePropertyType, IssuePropertyValue


class UUIDInFilter(filters.BaseInFilter, filters.UUIDFilter):
    pass


class MultiValueCSVWidget(CSVWidget):
    """CSVWidget 的 value_from_datadict 走 data.get——QueryDict setlist 多值只取最后一项，
    rich filters 单 leaf 多值会被静默折叠（M2 属性贯穿深化实测发现，exact/in 同样潜伏）。
    此 widget 改走 getlist：多值全取，单值回落 CSV 原语义（逗号拆分）。"""

    def value_from_datadict(self, data, files, name):
        if hasattr(data, "getlist"):
            values = data.getlist(name)
            if len(values) > 1:
                return values
        return super().value_from_datadict(data, files, name)


class CharInFilter(filters.BaseInFilter, filters.CharFilter):
    pass


class DateCSVRangeFilter(filters.BaseCSVFilter, filters.DateFilter):
    """Comma-separated date range ("YYYY-MM-DD,YYYY-MM-DD") for DateTimeField columns.

    Parses the CSV value the UI sends into a list of dates so it can be paired with a
    ``date__range`` lookup — comparing the date component, which makes both bounds
    inclusive whole days.
    """

    pass


class BaseFilterSet(FilterSet):
    @classmethod
    def get_filters(cls):
        """
        Get all filters for the filterset, including dynamically created __exact filters.
        """
        # Get the standard filters first
        filters = super().get_filters()

        # Add __exact versions for filters that have 'exact' lookup
        exact_filters = {}
        for filter_name, filter_obj in filters.items():
            if hasattr(filter_obj, "lookup_expr") and filter_obj.lookup_expr == "exact":
                exact_field_name = f"{filter_name}__exact"
                if exact_field_name not in filters:
                    # Copy the filter object as-is and assign it to the new name
                    exact_filters[exact_field_name] = copy.deepcopy(filter_obj)

        # Add the exact filters to the main filters dict
        filters.update(exact_filters)
        return filters

    def build_combined_q(self):
        """
        Build a combined Q object from all bound filters.

        For filters with custom methods, we call them and expect Q objects (or wrap
        QuerySets as subqueries for backward compatibility).
        For standard field filters, we build Q objects directly from field lookups.

        Returns:
            Q object representing all filter conditions combined.
        """
        # Ensure form validation has occurred
        self.errors

        combined_q = Q()

        # Handle case where cleaned_data might be None or empty
        if not self.form.cleaned_data:
            return combined_q

        # Only process filters that were actually provided in the request data
        # This avoids processing all declared filters with None/empty default values
        provided_filters = set(self.data.keys()) if self.data else set()

        for name, value in self.form.cleaned_data.items():
            # Skip filters that weren't provided in the request
            if name not in provided_filters:
                continue

            f = self.filters[name]

            # Build the Q object for this filter
            if f.method is not None:
                # Custom filter method - call it to get Q object
                res = f.filter(self.queryset, value)
                if isinstance(res, Q):
                    q_piece = res
                elif isinstance(res, models.QuerySet):
                    # Backward compatibility: wrap QuerySet as subquery
                    q_piece = Q(pk__in=res.values("pk"))
                else:
                    raise TypeError(
                        f"Filter method '{name}' must return Q object or QuerySet, got {type(res).__name__}"
                    )
            else:
                # Standard field filter - build Q object directly
                lookup = f"{f.field_name}__{f.lookup_expr}"
                q_piece = Q(**{lookup: value})

            # Apply exclude/include logic
            if getattr(f, "exclude", False):
                combined_q &= ~q_piece
            else:
                combined_q &= q_piece

        return combined_q

    def filter_queryset(self, queryset):
        """
        Override to use Q-based filtering for compatibility with DjangoFilterBackend.

        This allows the same filterset to work with both ComplexFilterBackend
        (which calls build_combined_q directly) and DjangoFilterBackend
        (which calls this method).
        """
        # Ensure form validation
        self.errors

        # Build combined Q and apply to queryset
        combined_q = self.build_combined_q()
        qs = queryset.filter(combined_q)

        # Apply distinct if any filter requires it (typically for many-to-many relations)
        for f in self.filters.values():
            if getattr(f, "distinct", False):
                return qs.distinct()

        return qs


class IssueFilterSet(BaseFilterSet):
    # Custom filter methods to handle soft delete exclusion for relations

    assignee_id = filters.UUIDFilter(method="filter_assignee_id")
    assignee_id__in = UUIDInFilter(method="filter_assignee_id_in", lookup_expr="in")

    cycle_id = filters.UUIDFilter(method="filter_cycle_id")
    cycle_id__in = UUIDInFilter(method="filter_cycle_id_in", lookup_expr="in")

    module_id = filters.UUIDFilter(method="filter_module_id")
    module_id__in = UUIDInFilter(method="filter_module_id_in", lookup_expr="in")

    mention_id = filters.UUIDFilter(method="filter_mention_id")
    mention_id__in = UUIDInFilter(method="filter_mention_id_in", lookup_expr="in")

    label_id = filters.UUIDFilter(method="filter_label_id")
    label_id__in = UUIDInFilter(method="filter_label_id_in", lookup_expr="in")

    # Direct field lookups remain the same
    created_by_id = filters.UUIDFilter(field_name="created_by_id")
    created_by_id__in = UUIDInFilter(field_name="created_by_id", lookup_expr="in")

    is_archived = filters.BooleanFilter(method="filter_is_archived")

    state_group = filters.CharFilter(field_name="state__group")
    state_group__in = CharInFilter(field_name="state__group", lookup_expr="in")

    state_id = filters.UUIDFilter(field_name="state_id")
    state_id__in = UUIDInFilter(field_name="state_id", lookup_expr="in")

    # 筛选 Type / Parent type（Step01 追赶 BE-3，B-6/B-7 后端面）：直查 type_id；
    # parent__type_id 按「父工作项的类型」过滤（Parent type 关系筛选）。
    # `__in` 形态：前端 rich filters 的多选条件统一发 `<key>__in`（BUG-08 复验补齐，
    # 缺它时 Parent type 多选下拉会 400 且列表清空）
    type_id = filters.UUIDFilter(field_name="type_id")
    type_id__in = UUIDInFilter(field_name="type_id", lookup_expr="in")
    parent__type_id = filters.UUIDFilter(field_name="parent__type_id")
    parent__type_id__in = UUIDInFilter(field_name="parent__type_id", lookup_expr="in")

    project_id = filters.UUIDFilter(field_name="project_id")
    project_id__in = UUIDInFilter(field_name="project_id", lookup_expr="in")

    # 自定义属性筛选（段 4 属性贯穿）：IssueComplexFilterBackend 已把
    # `customproperty_<id>__<op>` 重写为这两个合成键，值编码 `<属性id>:<原值>`。
    # 两个键在 preprocess 后均为列表（QueryDict setlist），故都用 CSV 形态的 CharInFilter 承接。
    custom_property_values = CharInFilter(method="filter_custom_property_values", widget=MultiValueCSVWidget)
    custom_property_values__in = CharInFilter(method="filter_custom_property_values_in", widget=MultiValueCSVWidget)
    # M2 属性贯穿深化：文本 contains（编码 `<属性id>:<原值>`）与数值比较（编码 `<属性id>:<op>:<原值>`），
    # 由 IssueComplexFilterBackend 把 `customproperty_<id>__contains|__gt|__lt` 重写为这两个合成键。
    custom_property_text_values = CharInFilter(method="filter_custom_property_text_values", widget=MultiValueCSVWidget)
    custom_property_number_values = CharInFilter(
        method="filter_custom_property_number_values", widget=MultiValueCSVWidget
    )

    subscriber_id = filters.UUIDFilter(method="filter_subscriber_id")
    subscriber_id__in = UUIDInFilter(method="filter_subscriber_id_in", lookup_expr="in")

    # created_at / updated_at are DateTimeFields, but the UI sends a bare calendar
    # date (yyyy-MM-dd, e.g. {"created_at__exact": "2026-07-30"}). An `exact` lookup
    # coerces that to midnight, so the filter only matched rows stamped exactly
    # 00:00:00 and silently returned an empty list. Compare the date component
    # instead so "created on <date>" means the whole day.
    # NOTE: `__date` is evaluated in the active timezone, which TimezoneMixin sets
    # from the user's profile (user_timezone) — not the browser's timezone. A user
    # whose profile timezone differs from their browser can still see off-by-one-day
    # results; that mismatch is tracked separately.
    # The same applies to ranges: the UI sends "YYYY-MM-DD,YYYY-MM-DD", and a plain
    # `range` on a DateTimeField turns the upper bound into that day's midnight, which
    # silently dropped every row created during the final day of the range.
    created_at = filters.DateFilter(field_name="created_at", lookup_expr="date")
    created_at__exact = filters.DateFilter(field_name="created_at", lookup_expr="date")
    created_at__range = DateCSVRangeFilter(field_name="created_at", lookup_expr="date__range")

    updated_at = filters.DateFilter(field_name="updated_at", lookup_expr="date")
    updated_at__exact = filters.DateFilter(field_name="updated_at", lookup_expr="date")
    updated_at__range = DateCSVRangeFilter(field_name="updated_at", lookup_expr="date__range")

    class Meta:
        model = Issue
        fields = {
            "start_date": ["exact", "range"],
            "target_date": ["exact", "range"],
            "created_at": ["exact", "range"],
            "updated_at": ["exact", "range"],
            "is_draft": ["exact"],
            "priority": ["exact", "in"],
        }

    def filter_is_archived(self, queryset, name, value):
        """
        Convenience filter: archived=true -> archived_at is not null,
        archived=false -> archived_at is null
        """
        if value in (True, "true", "True", 1, "1"):
            return Q(archived_at__isnull=False)
        if value in (False, "false", "False", 0, "0"):
            return Q(archived_at__isnull=True)
        return Q()  # No filter

    # Filter methods with soft delete exclusion for relations

    def filter_assignee_id(self, queryset, name, value):
        """Filter by assignee ID, excluding soft deleted users"""
        return Q(
            issue_assignee__assignee_id=value,
            issue_assignee__deleted_at__isnull=True,
        )

    def filter_assignee_id_in(self, queryset, name, value):
        """Filter by assignee IDs (in), excluding soft deleted users"""
        return Q(
            issue_assignee__assignee_id__in=value,
            issue_assignee__deleted_at__isnull=True,
        )

    def filter_cycle_id(self, queryset, name, value):
        """Filter by cycle ID, excluding soft deleted cycles"""
        return Q(
            issue_cycle__cycle_id=value,
            issue_cycle__deleted_at__isnull=True,
        )

    def filter_cycle_id_in(self, queryset, name, value):
        """Filter by cycle IDs (in), excluding soft deleted cycles"""
        return Q(
            issue_cycle__cycle_id__in=value,
            issue_cycle__deleted_at__isnull=True,
        )

    def filter_module_id(self, queryset, name, value):
        """Filter by module ID, excluding soft deleted modules"""
        return Q(
            issue_module__module_id=value,
            issue_module__deleted_at__isnull=True,
        )

    def filter_module_id_in(self, queryset, name, value):
        """Filter by module IDs (in), excluding soft deleted modules"""
        return Q(
            issue_module__module_id__in=value,
            issue_module__deleted_at__isnull=True,
        )

    def filter_mention_id(self, queryset, name, value):
        """Filter by mention ID, excluding soft deleted users"""
        return Q(
            issue_mention__mention_id=value,
            issue_mention__deleted_at__isnull=True,
        )

    def filter_mention_id_in(self, queryset, name, value):
        """Filter by mention IDs (in), excluding soft deleted users"""
        return Q(
            issue_mention__mention_id__in=value,
            issue_mention__deleted_at__isnull=True,
        )

    def filter_label_id(self, queryset, name, value):
        """Filter by label ID, excluding soft deleted labels"""
        return Q(
            label_issue__label_id=value,
            label_issue__deleted_at__isnull=True,
        )

    def filter_label_id_in(self, queryset, name, value):
        """Filter by label IDs (in), excluding soft deleted labels"""
        return Q(
            label_issue__label_id__in=value,
            label_issue__deleted_at__isnull=True,
        )

    def filter_subscriber_id(self, queryset, name, value):
        """Filter by subscriber ID, excluding soft deleted users"""
        return Q(
            issue_subscribers__subscriber_id=value,
            issue_subscribers__deleted_at__isnull=True,
        )

    def filter_subscriber_id_in(self, queryset, name, value):
        """Filter by assignee IDs (in), excluding soft deleted users"""
        return Q(
            issue_subscribers__subscriber_id__in=value,
            issue_subscribers__deleted_at__isnull=True,
        )

    # ---------- 自定义属性筛选（段 4 属性贯穿） ----------

    @staticmethod
    def _coerce_custom_property_value(property_obj: IssueProperty, raw: str):
        """按 property_type 规整前端送来的字符串值；不可规整时返回 None（该条件不命中）。"""
        if property_obj.property_type == IssuePropertyType.BOOLEAN:
            lowered = str(raw).strip().lower()
            if lowered in ("true", "1", "yes"):
                return True
            if lowered in ("false", "0", "no"):
                return False
            return None
        if property_obj.property_type == IssuePropertyType.DECIMAL:
            try:
                return float(raw)
            except (TypeError, ValueError):
                return None
        # text / url / date / option id / member id：字符串原样匹配
        return str(raw)

    def _custom_property_match_q(self, property_id: str, raw_values) -> Q:
        """单属性匹配 Q：值按属性类型规整后与 IssuePropertyValue 匹配。

        - 多值容器（下拉/成员 is_multi）：`value__contains=[v]`（JSONB @>），组内 OR；
        - 其余：`value__in=<规整值列表>`（组内 OR，即「任一命中」）；
        - 属性不存在 / 非本项目池 / 已禁用：空匹配（不泄露任何行）。
        """
        property_obj = (
            IssueProperty.objects.filter(
                id=property_id,
                is_active=True,
                deleted_at__isnull=True,
            ).first()
            if property_id
            else None
        )
        if property_obj is None:
            return Q(pk__in=[])

        coerced_values = [
            coerced
            for coerced in (self._coerce_custom_property_value(property_obj, raw) for raw in raw_values)
            if coerced is not None
        ]
        if not coerced_values:
            return Q(pk__in=[])

        is_multi_container = property_obj.property_type in (
            IssuePropertyType.OPTION,
            IssuePropertyType.MEMBER,
        ) and bool((property_obj.settings or {}).get("is_multi"))

        value_q = Q()
        if is_multi_container:
            for coerced in coerced_values:
                value_q |= Q(issue_property_values__value__contains=[coerced])
        else:
            value_q = Q(issue_property_values__value__in=coerced_values)

        return (
            Q(
                issue_property_values__issue_property_id=property_obj.id,
                issue_property_values__deleted_at__isnull=True,
            )
            & value_q
        )

    def _group_encoded_values(self, encoded_values) -> dict:
        """把 `<属性id>:<原值>` 编码串按属性 id 分组（值内冒号由 split maxsplit=1 保留）。"""
        grouped = defaultdict(list)
        for encoded in encoded_values:
            if not isinstance(encoded, str) or ":" not in encoded:
                continue
            property_id, raw = encoded.split(":", 1)
            grouped[property_id].append(raw)
        return grouped

    def filter_custom_property_values(self, queryset, name, value):
        """`custom_property_values`（单值条件列表）：组间 AND、组内 OR。"""
        q = Q()
        for property_id, raw_values in self._group_encoded_values(value).items():
            q &= self._custom_property_match_q(property_id, raw_values)
        return q

    def filter_custom_property_values_in(self, queryset, name, value):
        """`custom_property_values__in`（多值条件列表）：组间 AND、组内 OR（任一命中）。"""
        q = Q()
        for property_id, raw_values in self._group_encoded_values(value).items():
            q &= self._custom_property_match_q(property_id, raw_values)
        return q

    # ---------- 自定义属性筛选·深化（M2：文本 contains / 数值比较） ----------

    @staticmethod
    def _scoped_property(property_id: str):
        """属性池范围校验：本项目（由属性自身 project 归属）、启用、未删；否则 None。"""
        return (
            IssueProperty.objects.filter(id=property_id, is_active=True, deleted_at__isnull=True).first()
            if property_id
            else None
        )

    @staticmethod
    def _coerce_custom_property_number(raw: str):
        """数值比较取值：解析失败返回 None（该条件不命中）。"""
        try:
            return float(str(raw).strip())
        except (TypeError, ValueError):
            return None

    @classmethod
    def _matched_issue_ids(cls, property_id: str, value_match) -> set:
        """取该属性的全部值行，在 Python 侧匹配后返回 issue_id 集合。

        JSONB 标量没有可靠的子串/跨类型比较算子，值行规模小（每属性每工作项至多一行），
        两步查询足够；规模上来后可换 `(value #>> '{}')::numeric` 原生 SQL 优化。
        """
        rows = IssuePropertyValue.objects.filter(
            issue_property_id=property_id,
            deleted_at__isnull=True,
        ).values_list("issue_id", "value")
        return {issue_id for issue_id, value in rows if value_match(value)}

    def _custom_property_text_match_q(self, property_id: str, raw_values) -> Q:
        """文本属性 contains（大小写不敏感，任一子串命中）。

        仅 text/rich_text/url 属性放行；其余类型（含数值/下拉）一律空匹配——
        操作符与属性类型不匹配是前端口径错误，后端不猜意图（不泄露任何行）。
        """
        property_obj = self._scoped_property(property_id)
        if property_obj is None or property_obj.property_type not in (
            IssuePropertyType.TEXT,
            IssuePropertyType.RICH_TEXT,
            IssuePropertyType.URL,
        ):
            return Q(pk__in=[])

        needles = [str(raw).strip().lower() for raw in raw_values if str(raw).strip()]
        if not needles:
            return Q(pk__in=[])

        def value_match(value) -> bool:
            hay = str(value).lower()
            return any(needle in hay for needle in needles)

        matched = self._matched_issue_ids(property_obj.id, value_match)
        return Q(pk__in=matched) if matched else Q(pk__in=[])

    def _custom_property_number_match_q(self, encoded_values) -> Q:
        """数值属性 gt/lt（编码 `<属性id>:<op>:<原值>`）：同属性多条件 AND（可组区间）。

        仅 decimal 属性放行；值行非数值（空串/文本）跳过该行不参与匹配。
        """
        grouped: dict[str, list[tuple[str, float]]] = defaultdict(list)
        for encoded in encoded_values:
            parts = encoded.split(":", 2)
            if len(parts) != 3:
                continue
            property_id, op, raw = parts
            if op not in ("gt", "lt"):
                continue
            threshold = self._coerce_custom_property_number(raw)
            if threshold is not None:
                grouped[property_id].append((op, threshold))

        q = Q()
        for property_id, comparisons in grouped.items():
            property_obj = self._scoped_property(property_id)
            if property_obj is None or property_obj.property_type != IssuePropertyType.DECIMAL:
                q &= Q(pk__in=[])
                continue

            def value_match(value, comparisons=comparisons) -> bool:
                try:
                    numeric = float(value)
                except (TypeError, ValueError):
                    return False
                return all(numeric > t if op == "gt" else numeric < t for op, t in comparisons)

            matched = self._matched_issue_ids(property_obj.id, value_match)
            q &= Q(pk__in=matched) if matched else Q(pk__in=[])
        return q

    def filter_custom_property_text_values(self, queryset, name, value):
        """`custom_property_text_values`（contains 条件列表）：组间 AND、组内 OR。"""
        q = Q()
        for property_id, raw_values in self._group_encoded_values(value).items():
            q &= self._custom_property_text_match_q(property_id, raw_values)
        return q

    def filter_custom_property_number_values(self, queryset, name, value):
        """`custom_property_number_values`（gt/lt 条件列表）：组间 AND、同属性条件 AND。"""
        return self._custom_property_number_match_q(value)
