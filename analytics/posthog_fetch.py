#!/usr/bin/env python3
"""
Fetch Pluks daily analytics from PostHog and emit structured JSON.

Required env vars:
  POSTHOG_API_KEY     - Personal or project API key (starts with phx_)
  POSTHOG_PROJECT_ID  - Numeric PostHog project ID

Optional:
  POSTHOG_HOST        - Defaults to https://us.posthog.com
  ANALYTICS_DATE      - ISO date (YYYY-MM-DD) for the report; defaults to yesterday (Asia/Kolkata)

Output: JSON on stdout, summary on stderr.
"""

import json
import os
import sys
from datetime import datetime, timedelta, timezone

try:
    import urllib.request
    import urllib.error
except ImportError:
    sys.exit("stdlib urllib not available")

POSTHOG_HOST = os.environ.get("POSTHOG_HOST", "https://us.posthog.com").rstrip("/")
POSTHOG_API_KEY = os.environ.get("POSTHOG_API_KEY", "")
POSTHOG_PROJECT_ID = os.environ.get("POSTHOG_PROJECT_ID", "")

IST = timezone(timedelta(hours=5, minutes=30))


def _report_date() -> str:
    override = os.environ.get("ANALYTICS_DATE", "")
    if override:
        return override
    yesterday = (datetime.now(IST) - timedelta(days=1)).date()
    return yesterday.isoformat()


def _query(sql: str) -> list:
    """Run a HogQL query against PostHog and return rows."""
    if not POSTHOG_API_KEY or not POSTHOG_PROJECT_ID:
        raise RuntimeError("POSTHOG_API_KEY and POSTHOG_PROJECT_ID must be set")

    url = f"{POSTHOG_HOST}/api/projects/{POSTHOG_PROJECT_ID}/query/"
    payload = json.dumps({"query": {"kind": "HogQLQuery", "query": sql}}).encode()
    req = urllib.request.Request(
        url,
        data=payload,
        headers={
            "Authorization": f"Bearer {POSTHOG_API_KEY}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read())
            return data.get("results", [])
    except urllib.error.HTTPError as e:
        body = e.read().decode(errors="replace")
        raise RuntimeError(f"PostHog API error {e.code}: {body}") from e


def _scalar(sql: str, default=0):
    rows = _query(sql)
    if rows and rows[0]:
        val = rows[0][0]
        return val if val is not None else default
    return default


def fetch(date: str) -> dict:
    prev = (datetime.fromisoformat(date) - timedelta(days=1)).date().isoformat()

    def count_event(event: str, day: str) -> int:
        return int(_scalar(
            f"SELECT count() FROM events WHERE event = '{event}'"
            f" AND toDate(timestamp, 'Asia/Kolkata') = '{day}'"
        ))

    def dau(day: str) -> int:
        return int(_scalar(
            f"SELECT count(DISTINCT distinct_id) FROM events"
            f" WHERE toDate(timestamp, 'Asia/Kolkata') = '{day}'"
        ))

    def platform_breakdown(day: str) -> list:
        rows = _query(
            f"SELECT properties.$os, count(DISTINCT distinct_id) as users"
            f" FROM events WHERE toDate(timestamp, 'Asia/Kolkata') = '{day}'"
            f" GROUP BY properties.$os ORDER BY users DESC"
        )
        return [{"platform": r[0] or "unknown", "users": int(r[1])} for r in rows]

    def surface_breakdown(day: str) -> list:
        rows = _query(
            f"SELECT properties.surface, count() as cnt"
            f" FROM events WHERE toDate(timestamp, 'Asia/Kolkata') = '{day}'"
            f" GROUP BY properties.surface ORDER BY cnt DESC"
        )
        return [{"surface": r[0] or "app", "count": int(r[1])} for r in rows]

    dau_today = dau(date)
    dau_prev = dau(prev)

    launches_today = count_event("$pageview", date) + count_event("app_launched", date)
    launches_prev = count_event("$pageview", prev) + count_event("app_launched", prev)

    installs_today = count_event("$install", date)
    installs_prev = count_event("$install", prev)

    updates_today = count_event("$autoupdate", date)
    updates_prev = count_event("$autoupdate", prev)

    sel_today = count_event("selection_captured", date)
    sel_prev = count_event("selection_captured", prev)
    sel_failed_today = count_event("selection_capture_failed", date)

    smart_today = count_event("smart_paste", date)
    errors_today = count_event("error", date)

    product_events = [
        ("Panel opened",        count_event("panel_opened", date),          count_event("panel_opened", prev)),
        ("History item clicked", count_event("history_item_clicked", date), count_event("history_item_clicked", prev)),
        ("Pasted via keyboard",  count_event("pasted_via_keyboard", date),  count_event("pasted_via_keyboard", prev)),
        ("Searches performed",   count_event("search_performed", date),     count_event("search_performed", prev)),
        ("Items deleted",        count_event("item_deleted", date),         count_event("item_deleted", prev)),
        ("History cleared",      count_event("history_cleared", date),      count_event("history_cleared", prev)),
    ]

    total_sel_attempts = sel_today + sel_failed_today
    capture_rate = (sel_today / total_sel_attempts * 100) if total_sel_attempts > 0 else 100.0

    return {
        "date": date,
        "prev_date": prev,
        "dau": {"today": dau_today, "prev": dau_prev},
        "traffic": {
            "launches": {"today": launches_today, "prev": launches_prev},
            "installs": {"today": installs_today, "prev": installs_prev},
            "updates": {"today": updates_today, "prev": updates_prev},
        },
        "product_events": [
            {"name": name, "today": today, "prev": prev_val}
            for name, today, prev_val in product_events
        ],
        "usage": {
            "selections_captured": {"today": sel_today, "prev": sel_prev},
            "smart_pastes": {"today": smart_today},
            "errors": {"today": errors_today},
            "capture_failed": sel_failed_today,
            "capture_rate_pct": round(capture_rate, 1),
        },
        "platforms": platform_breakdown(date),
        "surfaces": surface_breakdown(date),
    }


if __name__ == "__main__":
    date = _report_date()
    print(f"Fetching analytics for {date}...", file=sys.stderr)
    try:
        data = fetch(date)
        print(json.dumps(data, indent=2))
    except RuntimeError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        sys.exit(1)
