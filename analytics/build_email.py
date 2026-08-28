#!/usr/bin/env python3
"""
Build the Pluks daily analytics HTML email from a JSON data dict.

Usage:
  python posthog_fetch.py | python build_email.py > email.html
  # or import and call build(data) directly
"""

import json
import sys
from datetime import datetime, timezone, timedelta

IST = timezone(timedelta(hours=5, minutes=30))
TEAL = "#6ee7b7"
ORANGE = "#fb923c"
RED = "#ef4444"
AMBER = "#f59e0b"
NEUTRAL = "#374151"


def _pct(today: int, prev: int) -> tuple[str, str]:
    """Return (arrow+pct text, css color)."""
    if prev == 0 and today == 0:
        return "— no data", "#6b7280"
    if prev == 0:
        return "— new today", "#6b7280"
    pct = (today - prev) / prev * 100
    if pct > 0:
        return f"↑ {pct:.1f}% vs yesterday", TEAL
    if pct < 0:
        return f"↓ {abs(pct):.1f}% vs yesterday", RED
    return f"→ 0.0% vs yesterday", "#6b7280"


def _dau_label(today: int, prev: int) -> tuple[str, str]:
    if prev == 0 and today == 0:
        return "first day of data", "#6b7280"
    if prev == 0:
        return "— new today", "#6b7280"
    pct = (today - prev) / prev * 100
    if pct > 0:
        return f"↑ {pct:.1f}% vs yesterday ({prev} DAU)", TEAL
    if pct < 0:
        return f"↓ {abs(pct):.1f}% vs yesterday ({prev} DAU)", RED
    return f"→ 0.0% vs yesterday ({prev} DAU)", "#6b7280"


def _delta_cell(today: int, prev: int) -> str:
    if prev == 0 and today == 0:
        return f'<span style="color:{NEUTRAL};font-size:11px;">—</span>'
    if prev == 0:
        return f'<span style="color:{NEUTRAL};font-size:11px;">—</span>'
    pct = (today - prev) / prev * 100
    if pct > 0:
        return f'<span style="color:{TEAL};font-size:11px;">↑ {pct:.1f}%</span>'
    if pct < 0:
        return f'<span style="color:{RED};font-size:11px;">↓ {abs(pct):.1f}%</span>'
    return f'<span style="color:{NEUTRAL};font-size:11px;">→ 0.0%</span>'


def _capture_color(rate: float) -> str:
    if rate >= 95:
        return TEAL
    if rate >= 80:
        return AMBER
    return RED


def _bar_segments(items: list, key: str, total: int) -> list[tuple[str, float]]:
    colors = [TEAL, ORANGE, "#a78bfa", "#60a5fa", "#fb7185"]
    return [
        (colors[i % len(colors)], (item[key] / total * 100) if total else 0)
        for i, item in enumerate(items)
    ]


def build(data: dict) -> str:
    date_str = data["date"]
    dt = datetime.fromisoformat(date_str)
    long_date = dt.strftime("%A, %-d %B %Y")
    short_date = dt.strftime("%a, %-d %b")

    dau_today = data["dau"]["today"]
    dau_prev = data["dau"]["prev"]
    dau_text, dau_color = _dau_label(dau_today, dau_prev)

    t = data["traffic"]
    launches_today = t["launches"]["today"]
    launches_prev = t["launches"]["prev"]
    installs_today = t["installs"]["today"]
    updates_today = t["updates"]["today"]
    l_text, l_color = _pct(launches_today, launches_prev)
    i_text = "— new today" if installs_today == 0 else f"{installs_today} installed"
    u_text = "— new today" if updates_today == 0 else f"{updates_today} updated"

    u = data["usage"]
    sel_today = u["selections_captured"]["today"]
    sel_prev = u["selections_captured"]["prev"]
    sel_text, sel_color = _pct(sel_today, sel_prev)
    smart_today = u["smart_pastes"]["today"]
    errors_today = u["errors"]["today"]
    capture_rate = u["capture_rate_pct"]
    capture_failed = u["capture_failed"]
    capture_color = _capture_color(capture_rate)

    platforms = data.get("platforms", [])
    surfaces = data.get("surfaces", [])
    platform_total = sum(p["users"] for p in platforms)
    surface_total = sum(s["count"] for s in surfaces)
    plat_segs = _bar_segments(platforms, "users", platform_total)
    surf_segs = _bar_segments(surfaces, "count", surface_total)

    def stat_card(label: str, value, subtitle: str, sub_color: str = "#6b7280") -> str:
        return f'''
      <td style="width:33%;padding:6px;">
        <div style="background:#111;border:1px solid #222;border-radius:10px;padding:16px;">
          <div style="font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;">{label}</div>
          <div style="font-size:26px;font-weight:700;color:#f9fafb;letter-spacing:-1px;">{value}</div>
          <div style="font-size:12px;color:{sub_color};margin-top:4px;">{subtitle}</div>
        </div>
      </td>'''

    product_rows = ""
    for ev in data["product_events"]:
        product_rows += f'''
      <tr>
        <td style="padding:10px 16px;font-size:13px;color:#d1d5db;border-bottom:1px solid #1c1c1c;">{ev["name"]}</td>
        <td style="padding:10px 16px;font-size:13px;font-weight:600;color:#f9fafb;text-align:right;border-bottom:1px solid #1c1c1c;">{ev["today"]}</td>
        <td style="padding:10px 16px;font-size:12px;color:#6b7280;text-align:right;border-bottom:1px solid #1c1c1c;">{ev["prev"]}</td>
        <td style="padding:10px 16px;text-align:right;border-bottom:1px solid #1c1c1c;">{_delta_cell(ev["today"], ev["prev"])}</td>
      </tr>'''

    def bar_html(segs: list[tuple[str, float]]) -> str:
        return "".join(
            f'<div style="display:inline-block;width:{pct:.1f}%;height:8px;background:{color};"></div>'
            for color, pct in segs
        )

    def legend_cells(items: list, key_name: str, count_key: str, segs: list) -> str:
        cells = ""
        for i, item in enumerate(items):
            color = segs[i][0]
            count = item[count_key]
            pct = (count / (sum(it[count_key] for it in items) or 1)) * 100
            cells += f'''
      <td style="padding:4px 12px;text-align:center;">
        <div style="width:8px;height:8px;border-radius:50%;background:{color};display:inline-block;margin-right:4px;vertical-align:middle;"></div>
        <span style="font-size:12px;color:#9ca3af;vertical-align:middle;">{item[key_name]}</span>
        <div style="font-size:14px;font-weight:600;color:#f9fafb;margin-top:2px;">{count} <span style="font-size:11px;color:#6b7280;font-weight:400;">({pct:.0f}%)</span></div>
      </td>'''
        return cells

    html = f'''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pluks Daily Analytics – {long_date}</title>
</head>
<body style="margin:0;padding:0;background:#0a0a0a;color:#e5e7eb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased;">
<div style="max-width:660px;margin:0 auto;padding:24px 16px;">

  <!-- Header -->
  <div style="text-align:center;padding:32px 0 8px;">
    <div style="font-size:22px;font-weight:700;color:#fff;letter-spacing:-0.5px;">
      plu<span style="color:{TEAL};">ks</span> <span style="color:{NEUTRAL};font-weight:400;">·</span> daily analytics
    </div>
    <div style="font-size:13px;color:#4b5563;margin-top:6px;">{long_date} &nbsp;·&nbsp; Asia/Kolkata</div>
  </div>

  <!-- DAU hero -->
  <div style="background:linear-gradient(135deg,#0d1f17 0%,#111 100%);border:1px solid #1c2e22;border-radius:12px;padding:24px;margin:24px 0;text-align:center;">
    <div style="font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:8px;">Daily Active Users</div>
    <div style="font-size:48px;font-weight:800;color:{TEAL};letter-spacing:-2px;">{dau_today}</div>
    <div style="font-size:13px;color:{dau_color};margin-top:4px;">
           {dau_text}
         </div>
  </div>

  <!-- Traffic -->
  <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;color:#6b7280;margin:32px 0 10px;">🚦 Traffic</div>
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr>
      {stat_card("Launches", launches_today, l_text, l_color)}
      {stat_card("Installs", installs_today, i_text)}
      {stat_card("Updates", updates_today, u_text)}
    </tr>
  </table>

  <!-- Product -->
  <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;color:#6b7280;margin:32px 0 10px;">📦 Product</div>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#111;border:1px solid #222;border-radius:10px;border-collapse:collapse;overflow:hidden;">
    <thead>
      <tr style="border-bottom:1px solid #222;">
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Event</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Today</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Yesterday</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Δ</th>
      </tr>
    </thead>
    <tbody>{product_rows}
    </tbody>
  </table>

  <!-- Usage -->
  <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;color:#6b7280;margin:32px 0 10px;">⚡ Usage</div>
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr>
      {stat_card("Selections captured", sel_today, sel_text, sel_color)}
      {stat_card("Smart pastes", smart_today, "— new today" if smart_today == 0 else f"{smart_today} today")}
      {stat_card("Errors", errors_today, "— new today" if errors_today == 0 else f"{errors_today} today")}
    </tr>
  </table>

  <div style="background:#111;border:1px solid #222;border-radius:10px;padding:14px 16px;margin-top:12px;display:flex;align-items:center;">
    <span style="font-size:13px;color:#9ca3af;">Capture success rate today:&nbsp;</span>
    <span style="font-size:14px;font-weight:700;color:{capture_color};">
      {capture_rate}%
    </span>
    <span style="font-size:12px;color:#4b5563;margin-left:8px;">({capture_failed} failed)</span>
  </div>

  <!-- Platforms -->
  <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;color:#6b7280;margin:32px 0 10px;">🖥️ Platform Breakdown</div>
  <div style="background:#111;border:1px solid #222;border-radius:10px;padding:16px;">
    <div style="height:8px;border-radius:4px;overflow:hidden;background:#1c1c1c;margin-bottom:16px;">
      {bar_html(plat_segs)}
    </div>
    <table width="100%" cellpadding="0" cellspacing="0">
      <tr>{legend_cells(platforms, "platform", "users", plat_segs)}</tr>
    </table>
  </div>

  <!-- Surfaces -->
  <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;color:#6b7280;margin:32px 0 10px;">🌐 Surface Breakdown</div>
  <div style="background:#111;border:1px solid #222;border-radius:10px;padding:16px;">
    <div style="height:8px;border-radius:4px;overflow:hidden;background:#1c1c1c;margin-bottom:16px;">
      {bar_html(surf_segs)}
    </div>
    <table width="100%" cellpadding="0" cellspacing="0">
      <tr>{legend_cells(surfaces, "surface", "count", surf_segs)}</tr>
    </table>
  </div>

  <!-- Footer -->
  <div style="text-align:center;padding:32px 0 16px;border-top:1px solid #111;margin-top:32px;">
    <div style="font-size:12px;color:{NEUTRAL};">
      Pluks Analytics Digest &nbsp;·&nbsp; Powered by PostHog<br>
      Datacenter/bot traffic excluded (truth-layer filter)<br>
      <a href="https://us.posthog.com" style="color:#6b7280;text-decoration:none;">Open PostHog dashboard →</a>
    </div>
  </div>

</div>
</body>
</html>'''
    return html


if __name__ == "__main__":
    data = json.load(sys.stdin)
    print(build(data))
