"""Shared UTC daily write-budget tracker for Cloudflare D1 Free Tier (K20).

Cloudflare D1 Free Tier enforces a 100,000 rows_written limit per UTC day across
ALL scripts and Worker operations combined. This module coordinates a hard ceiling
(default 85,000 rows_written/day) persisted in data/.d1_budget_YYYY-MM-DD.json so
cron/manual scripts stop before triggering D1 quota lockout.
"""

from __future__ import annotations

import datetime
import json
import sys
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BUDGET_DIR = ROOT / "data"
DEFAULT_DAILY_CEILING = 85_000
EXIT_BUDGET_EXCEEDED = 2


class D1BudgetExceededError(RuntimeError):
    """Raised when a remote write would breach the shared UTC daily ceiling."""


def current_utc_day() -> str:
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")


class D1DailyBudget:
    """Persistent UTC daily counter for cumulative remote D1 rows_written."""

    def __init__(
        self,
        ceiling: int = DEFAULT_DAILY_CEILING,
        budget_dir: Path | str = DEFAULT_BUDGET_DIR,
        day_key: str | None = None,
    ) -> None:
        self.ceiling = max(1, int(ceiling))
        self.budget_dir = Path(budget_dir)
        self.day_key = day_key or current_utc_day()
        self.path = self.budget_dir / f".d1_budget_{self.day_key}.json"
        self.total_rows_written = 0
        self.runs: list[dict[str, Any]] = []
        self._load()

    def _load(self) -> None:
        if not self.path.exists():
            return
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception:
            return
        if not isinstance(raw, dict):
            return
        if str(raw.get("date") or self.day_key) != self.day_key:
            return
        self.total_rows_written = max(0, int(raw.get("total_rows_written") or 0))
        runs = raw.get("runs")
        if isinstance(runs, list):
            self.runs = [r for r in runs if isinstance(r, dict)][-200:]

    def _save(self) -> None:
        self.budget_dir.mkdir(parents=True, exist_ok=True)
        payload = {
            "date": self.day_key,
            "ceiling": self.ceiling,
            "total_rows_written": self.total_rows_written,
            "remaining": self.remaining(),
            "updated_at": round(time.time(), 2),
            "runs": self.runs[-200:],
        }
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.path)

    def remaining(self) -> int:
        return max(0, self.ceiling - self.total_rows_written)

    def check_can_write(self, estimated_rows: int = 1) -> None:
        est = max(0, int(estimated_rows))
        if self.total_rows_written >= self.ceiling or (est > 0 and self.total_rows_written + est > self.ceiling):
            raise D1BudgetExceededError(
                f"Shared D1 UTC daily budget exceeded for {self.day_key}: "
                f"used={self.total_rows_written}, estimated={est}, ceiling={self.ceiling}"
            )

    def record(self, script_name: str, rows_written: int, batch: str = "") -> int:
        rw = max(0, int(rows_written))
        self.total_rows_written += rw
        self.runs.append(
            {
                "script": script_name,
                "rows_written": rw,
                "batch": batch,
                "ts": round(time.time(), 2),
            }
        )
        self._save()
        return self.total_rows_written


def abort_on_budget(exc: D1BudgetExceededError) -> None:
    print(f"ABORT [D1 Budget]: {exc}", file=sys.stderr, flush=True)
    sys.exit(EXIT_BUDGET_EXCEEDED)
