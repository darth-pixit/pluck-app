#!/usr/bin/env python3
"""Daily Pluks analytics digest.

Fetches GitHub Releases download stats for darth-pixit/pluks-releases and
emails a styled HTML dashboard.

Required env vars:
  GMAIL_ADDRESS        sender Gmail address
  GMAIL_APP_PASSWORD   16-character Gmail App Password
Optional:
  GH_TOKEN             GitHub PAT (public repo; adds rate-limit headroom)
  RECIPIENT            override default recipient
"""

import json
import os
import smtplib
import urllib.request
from datetime import datetime, timezone
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

RELEASES_REPO = "darth-pixit/pluks-releases"
DEFAULT_RECIPIENT = "parth.dixit@alumni.iitd.ac.in"

MAC_KEYS = (".dmg", "universal.app.tar.gz", "_mac", "-mac", "darwin")
WIN_KEYS = (".exe", ".msi", "_win", "-win", "windows")
LINUX_KEYS = (".appimage", ".deb", ".rpm")


def gh_get(path):
    url = f"https://api.github.com{path}"
    req = urllib.request.Request(url)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    req.add_header("User-Agent", "pluks-analytics/1.0")
    token = os.environ.get("GH_TOKEN", "")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read())


def classify(name):
    n = name.lower()
    if n.endswith((".sig", ".json")):
        return "meta"
    if "extension" in n:
        return "extension"
    if any(k in n for k in MAC_KEYS):
        return "mac"
    if any(k in n for k in WIN_KEYS):
        return "windows"
    if any(k in n for k in LINUX_KEYS):
        return "linux"
    return "other"


def collect():
    releases, page = [], 1
    while True:
        batch = gh_get(f"/repos/{RELEASES_REPO}/releases?per_page=100&page={page}")
        if not batch:
            break
        releases.extend(batch)
        if len(batch) < 100:
            break
        page += 1

    rows = []
    totals = dict(mac=0, windows=0, linux=0, extension=0, update_checks=0, installs=0)

    for rel in releases:
        r = dict(
            version=rel["tag_name"],
            published=rel["published_at"][:10],
            prerelease=rel.get("prerelease", False),
            mac=0, windows=0, linux=0, extension=0, update_checks=0, total_installs=0,
        )
        for asset in rel.get("assets", []):
            n = asset["name"]
            c = asset["download_count"]
            kind = classify(n)
            if n.lower() == "latest.json":
                r["update_checks"] += c
                totals["update_checks"] += c
            elif kind in ("mac", "windows", "linux"):
                r[kind] += c
                r["total_installs"] += c
                totals[kind] += c
                totals["installs"] += c
            elif kind == "extension":
                r["extension"] += c
                totals["extension"] += c
        rows.append(r)

    return rows, totals


def pct(part, total):
    return f"{100 * part // total}%" if total else "—"


def bar_width(part, total):
    return max(1, 100 * part // total) if total else 0


def build_html(rows, totals):
    today = datetime.now(timezone.utc).strftime("%B %d, %Y")
    latest = rows[0] if rows else {}

    mac_pct = pct(totals["mac"], totals["installs"])
    win_pct = pct(totals["windows"], totals["installs"])
    lin_pct = pct(totals["linux"], totals["installs"])
    mac_w = bar_width(totals["mac"], totals["installs"])
    win_w = bar_width(totals["windows"], totals["installs"])
    lin_w = bar_width(totals["linux"], totals["installs"])

    release_rows = ""
    for r in rows:
        badge = (
            "<span style='font-size:10px;background:#f59e0b;color:#000;"
            "padding:2px 5px;border-radius:3px;margin-right:4px;'>pre</span>"
            if r["prerelease"] else ""
        )
        release_rows += (
            f"<tr>"
            f"<td style='padding:9px 12px;border-bottom:1px solid #1e293b;font-weight:600;white-space:nowrap;'>{badge}{r['version']}</td>"
            f"<td style='padding:9px 12px;border-bottom:1px solid #1e293b;color:#94a3b8;'>{r['published']}</td>"
            f"<td style='padding:9px 12px;border-bottom:1px solid #1e293b;text-align:right;'>{r['update_checks']:,}</td>"
            f"<td style='padding:9px 12px;border-bottom:1px solid #1e293b;text-align:right;color:#38bdf8;'>{r['mac']:,}</td>"
            f"<td style='padding:9px 12px;border-bottom:1px solid #1e293b;text-align:right;color:#a78bfa;'>{r['windows']:,}</td>"
            f"<td style='padding:9px 12px;border-bottom:1px solid #1e293b;text-align:right;color:#34d399;'>{r['linux']:,}</td>"
            f"</tr>"
        )

    return f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#090e1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#e2e8f0;">
<table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="background:#090e1a;">
<tr><td align="center" style="padding:32px 16px;">
<table width="600" cellpadding="0" cellspacing="0" role="presentation" style="max-width:600px;width:100%;">

  <!-- HEADER -->
  <tr><td style="background:#0f172a;border-radius:14px 14px 0 0;padding:28px 32px 24px;border-bottom:1px solid #1e293b;">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
      <td>
        <div style="font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#475569;margin-bottom:6px;">Pluks · Daily Analytics</div>
        <div style="font-size:24px;font-weight:700;color:#f1f5f9;letter-spacing:-.5px;">Download &amp; Growth Report</div>
        <div style="font-size:13px;color:#64748b;margin-top:5px;">{today} · UTC</div>
      </td>
      <td align="right" valign="top">
        <div style="background:linear-gradient(135deg,#0ea5e9,#6366f1);border-radius:8px;padding:8px 14px;display:inline-block;text-align:center;">
          <div style="font-size:11px;color:rgba(255,255,255,.7);margin-bottom:2px;">Latest</div>
          <div style="font-size:16px;font-weight:700;color:#fff;">{latest.get('version', '—')}</div>
        </div>
      </td>
    </tr></table>
  </td></tr>

  <!-- KPI TILES -->
  <tr><td style="background:#0f172a;padding:24px 32px;border-bottom:1px solid #1e293b;">
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
      <td width="23%" style="text-align:center;background:#0a1628;border-radius:10px;padding:18px 8px;border:1px solid #1e293b;">
        <div style="font-size:30px;font-weight:800;color:#e2e8f0;letter-spacing:-1px;">{totals['installs']:,}</div>
        <div style="font-size:11px;color:#64748b;margin-top:5px;text-transform:uppercase;letter-spacing:.06em;">Total Installs</div>
      </td>
      <td width="3%"></td>
      <td width="23%" style="text-align:center;background:#0a1628;border-radius:10px;padding:18px 8px;border:1px solid #1e293b;">
        <div style="font-size:30px;font-weight:800;color:#0ea5e9;letter-spacing:-1px;">{totals['update_checks']:,}</div>
        <div style="font-size:11px;color:#64748b;margin-top:5px;text-transform:uppercase;letter-spacing:.06em;">Update Checks</div>
      </td>
      <td width="3%"></td>
      <td width="23%" style="text-align:center;background:#0a1628;border-radius:10px;padding:18px 8px;border:1px solid #1e293b;">
        <div style="font-size:30px;font-weight:800;color:#38bdf8;letter-spacing:-1px;">{totals['mac']:,}</div>
        <div style="font-size:11px;color:#64748b;margin-top:5px;text-transform:uppercase;letter-spacing:.06em;">macOS {mac_pct}</div>
      </td>
      <td width="3%"></td>
      <td width="25%" style="text-align:center;background:#0a1628;border-radius:10px;padding:18px 8px;border:1px solid #1e293b;">
        <div style="font-size:30px;font-weight:800;color:#a78bfa;letter-spacing:-1px;">{totals['windows']:,}</div>
        <div style="font-size:11px;color:#64748b;margin-top:5px;text-transform:uppercase;letter-spacing:.06em;">Windows {win_pct}</div>
      </td>
    </tr></table>
  </td></tr>

  <!-- PLATFORM BAR -->
  <tr><td style="background:#0f172a;padding:4px 32px 24px;border-bottom:1px solid #1e293b;">
    <div style="font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.08em;margin-bottom:10px;">Platform split (all-time installs)</div>
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-radius:6px;overflow:hidden;"><tr>
      {"" if not totals["mac"] else f'<td width="{mac_w}%" style="background:#0ea5e9;height:10px;border-radius:4px 0 0 4px;"></td>'}
      {"" if not totals["windows"] else f'<td width="{win_w}%" style="background:#a78bfa;height:10px;"></td>'}
      {"" if not totals["linux"] else f'<td width="{lin_w}%" style="background:#34d399;height:10px;border-radius:0 4px 4px 0;"></td>'}
    </tr></table>
    <div style="font-size:12px;color:#94a3b8;margin-top:8px;">
      <span style="color:#0ea5e9;">&#9632;</span> macOS {mac_pct}&nbsp;&nbsp;&nbsp;
      <span style="color:#a78bfa;">&#9632;</span> Windows {win_pct}&nbsp;&nbsp;&nbsp;
      <span style="color:#34d399;">&#9632;</span> Linux {lin_pct}
    </div>
  </td></tr>

  <!-- RELEASE TABLE -->
  <tr><td style="background:#0f172a;padding:0 32px 28px;border-bottom:1px solid #1e293b;">
    <div style="font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.08em;padding:22px 0 12px;">Downloads by Release</div>
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation" style="border-radius:8px;overflow:hidden;border:1px solid #1e293b;">
      <tr style="background:#0d1c2e;">
        <th style="padding:10px 12px;text-align:left;font-size:11px;color:#64748b;font-weight:600;letter-spacing:.06em;text-transform:uppercase;">Version</th>
        <th style="padding:10px 12px;text-align:left;font-size:11px;color:#64748b;font-weight:600;letter-spacing:.06em;text-transform:uppercase;">Released</th>
        <th style="padding:10px 12px;text-align:right;font-size:11px;color:#64748b;font-weight:600;letter-spacing:.06em;text-transform:uppercase;">Upd checks</th>
        <th style="padding:10px 12px;text-align:right;font-size:11px;color:#38bdf8;font-weight:600;letter-spacing:.06em;text-transform:uppercase;">macOS</th>
        <th style="padding:10px 12px;text-align:right;font-size:11px;color:#a78bfa;font-weight:600;letter-spacing:.06em;text-transform:uppercase;">Windows</th>
        <th style="padding:10px 12px;text-align:right;font-size:11px;color:#34d399;font-weight:600;letter-spacing:.06em;text-transform:uppercase;">Linux</th>
      </tr>
      {release_rows}
    </table>
  </td></tr>

  <!-- SIGNALS ROW -->
  <tr><td style="background:#0f172a;padding:0 32px 28px;">
    <div style="font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.08em;padding:22px 0 14px;">Other Signals</div>
    <table width="100%" cellpadding="0" cellspacing="0" role="presentation"><tr>
      <td width="48%" style="background:#0a1628;border-radius:8px;padding:16px;border:1px solid #1e293b;">
        <div style="font-size:11px;color:#64748b;margin-bottom:6px;text-transform:uppercase;letter-spacing:.06em;">Browser Extension Downloads</div>
        <div style="font-size:22px;font-weight:700;color:#fbbf24;">{totals['extension']:,}</div>
        <div style="font-size:12px;color:#475569;margin-top:4px;">pluks-extension.zip (all versions)</div>
      </td>
      <td width="4%"></td>
      <td width="48%" style="background:#0a1628;border-radius:8px;padding:16px;border:1px solid #1e293b;">
        <div style="font-size:11px;color:#64748b;margin-bottom:6px;text-transform:uppercase;letter-spacing:.06em;">Legacy Updater (&le; v0.7.2)</div>
        <div style="font-size:22px;font-weight:700;color:#94a3b8;">Active</div>
        <div style="font-size:12px;color:#475569;margin-top:4px;">pluck-app endpoint serving manifests</div>
      </td>
    </tr></table>
  </td></tr>

  <!-- FOOTER -->
  <tr><td style="background:#060b14;border-radius:0 0 14px 14px;padding:20px 32px;border-top:1px solid #1e293b;">
    <div style="font-size:11px;color:#334155;text-align:center;line-height:1.8;">
      Automated daily digest &middot; Data from GitHub Releases API<br>
      <a href="https://pluks.app" style="color:#0ea5e9;text-decoration:none;">pluks.app</a>
      &nbsp;&middot;&nbsp;
      <a href="https://github.com/darth-pixit/pluks-releases/releases" style="color:#475569;text-decoration:none;">releases</a>
    </div>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>"""


def send_email(html_body, subject):
    sender = os.environ["GMAIL_ADDRESS"]
    password = os.environ["GMAIL_APP_PASSWORD"]
    recipient = os.environ.get("RECIPIENT", DEFAULT_RECIPIENT)

    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = sender
    msg["To"] = recipient
    msg.attach(MIMEText(html_body, "html", "utf-8"))

    with smtplib.SMTP_SSL("smtp.gmail.com", 465) as server:
        server.login(sender, password)
        server.sendmail(sender, recipient, msg.as_string())
    print(f"Sent: {subject} -> {recipient}")


if __name__ == "__main__":
    print("Collecting Pluks release stats...")
    rows, totals = collect()
    print(f"  Releases: {len(rows)}, Total installs: {totals['installs']}, Update checks: {totals['update_checks']}")
    today_str = datetime.now(timezone.utc).strftime("%b %d, %Y")
    subject = f"Pluks Analytics — {today_str}"
    html = build_html(rows, totals)
    send_email(html, subject)
