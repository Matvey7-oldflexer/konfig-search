"""Time-weighted 90-day median price statistics shared across KONFIG ETL scripts (K11)."""

from __future__ import annotations

import datetime
from typing import Any


def parse_utc_day_ordinal(day_key: str) -> int | None:
    try:
        dt = datetime.date.fromisoformat(str(day_key or "")[:10])
        return dt.toordinal()
    except ValueError:
        return None


def compute_weighted_median_90d(
    points: list[dict[str, Any]],
    current_price: int,
    now_day_key: str | None = None,
) -> dict[str, Any]:
    """Computes time-weighted 90d median, min/max, prev_price, and drop vs median from sparse history."""
    cur_p = max(0, int(round(current_price or 0)))
    if not now_day_key:
        now_day_key = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    now_ord = parse_utc_day_ordinal(now_day_key) or datetime.datetime.now(datetime.timezone.utc).date().toordinal()
    win_start = now_ord - 89

    by_day: dict[int, int] = {}
    for pt in points or []:
        d = parse_utc_day_ordinal(str(pt.get("day_key") or ""))
        p = int(round(float(pt.get("min_price") or 0)))
        if d is None or p <= 0:
            continue
        if d not in by_day or p < by_day[d]:
            by_day[d] = p

    sorted_pts = sorted(by_day.items(), key=lambda x: x[0])
    points_count = len(sorted_pts)

    prev_price: int | None = None
    for _, pr in reversed(sorted_pts):
        if cur_p > 0 and pr != cur_p:
            prev_price = pr
            break

    if not sorted_pts:
        return {
            "current_price": cur_p,
            "min_90d": cur_p,
            "max_90d": cur_p,
            "median_90d": cur_p,
            "prev_price": prev_price,
            "history_drop_rub": 0,
            "history_drop_pct": 0.0,
            "points_count": 0,
            "is_period_low": cur_p > 0,
        }

    weighted: list[tuple[int, int]] = []
    for i, (day_ord, pr) in enumerate(sorted_pts):
        next_boundary = sorted_pts[i + 1][0] if i + 1 < len(sorted_pts) else now_ord + 1
        seg_start = max(day_ord, win_start)
        seg_end = min(next_boundary, now_ord + 1)
        weight = seg_end - seg_start
        if weight > 0:
            weighted.append((pr, weight))

    if not weighted:
        weighted.append((cur_p if cur_p > 0 else sorted_pts[-1][1], 1))

    seg_prices = [p for p, _ in weighted]
    eff_prices = seg_prices + ([cur_p] if cur_p > 0 else [])
    min_90 = min(eff_prices)
    max_90 = max(eff_prices)

    by_price = sorted(weighted, key=lambda x: x[0])
    total_w = sum(w for _, w in by_price)
    half = total_w / 2.0
    cum = 0.0
    median_90 = by_price[-1][0]
    for i, (pr, w) in enumerate(by_price):
        cum += w
        if cum > half:
            median_90 = pr
            break
        if cum == half:
            if i + 1 < len(by_price):
                median_90 = int(round((pr + by_price[i + 1][0]) / 2.0))
            else:
                median_90 = pr
            break

    drop_rub = max(0, median_90 - cur_p) if (cur_p > 0 and median_90 > cur_p) else 0
    drop_pct = round((drop_rub * 100.0) / median_90, 1) if (drop_rub > 0 and median_90 > 0) else 0.0

    return {
        "current_price": cur_p,
        "min_90d": min_90,
        "max_90d": max_90,
        "median_90d": median_90,
        "prev_price": prev_price,
        "history_drop_rub": drop_rub,
        "history_drop_pct": drop_pct,
        "points_count": points_count,
        "is_period_low": bool(cur_p > 0 and cur_p <= min_90),
    }
