# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from calendar import monthrange
from datetime import date

from django.utils import timezone

from plane.db.models.issue_recurrence import RecurrenceFrequency


def recurrence_today():
    return timezone.localdate(timezone=timezone.get_default_timezone())


def _ceil_div(value, divisor):
    return -(-value // divisor)


def _date_from_ordinal(ordinal):
    if 1 <= ordinal <= date.max.toordinal():
        return date.fromordinal(ordinal)
    return None


def next_occurrence(rule, on_or_after):
    """Return the first valid day on/after the bound, strictly after the configuration day."""
    anchor = rule.anchor_date
    bound = max(on_or_after.toordinal(), anchor.toordinal() + 1)
    if bound > date.max.toordinal():
        return None

    if rule.frequency == RecurrenceFrequency.DAILY:
        steps = _ceil_div(bound - anchor.toordinal(), rule.interval)
        result = _date_from_ordinal(anchor.toordinal() + steps * rule.interval)
    elif rule.frequency == RecurrenceFrequency.WEEKLY:
        week_zero = anchor.toordinal() - anchor.weekday()
        week = _ceil_div((bound - week_zero) // 7, rule.interval) * rule.interval
        weekdays = sorted(rule.weekly_by_days or [anchor.weekday()])
        start = week_zero + week * 7
        candidate = next((start + day for day in weekdays if start + day >= bound), None)
        result = _date_from_ordinal(candidate if candidate is not None else start + rule.interval * 7 + weekdays[0])
    else:
        start = date.fromordinal(bound)
        month_zero = anchor.year * 12 + anchor.month - 1
        distance = start.year * 12 + start.month - 1 - month_zero
        month = month_zero + _ceil_div(distance, rule.interval) * rule.interval
        day = rule.monthly_by_date or anchor.day
        result = _date_in_month(month, day)
        if result is not None and result < start:
            result = _date_in_month(month + rule.interval, day)

    if result and (not rule.end_date or result <= rule.end_date):
        return result
    return None


def _date_in_month(month_index, day):
    year, month_zero = divmod(month_index, 12)
    if year > date.max.year:
        return None
    month = month_zero + 1
    return date(year, month, min(day, monthrange(year, month)[1]))
