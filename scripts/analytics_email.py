#!/usr/bin/env python3
"""Daily Pluks analytics email — GitHub releases + download stats."""

import os
import smtplib
import json
import urllib.request
import urllib.error
from datetime import datetime, timezone
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "")
GMAIL_USER = os.environ.get("GMAIL_USER", "")
GMAIL_APP_PASSWORD = os.environ.get("GMAIL_APP_PASSWORD", "")
RECIPIENT = os.environ.get("ANALYTICS_RECIPIENT", "parth.dixit@alumni.iitd.ac.in")

REPOS = {
    "update_endpoint": ("darth-pixit", "pluck-app"),
    "releases": ("darth-pixit", "pluks-releases"),
}


def gh_get(path):
    url = f"https://api.github.com{path}"
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {GITHUB_TOKEN}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
    })
    try:
        with urllib.request.urlopen(req) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError:
        return None


def fetch_releases(owner, repo):
    data = gh_get(f"/repos/{owner}/{repo}/releases?per_page=20")
    return data or []


def fetch_traffic_views(owner, repo):
    data = gh_get(f"/repos/{owner}/{repo}/traffic/views")
    return data or {}


def fetch_traffic_clones(owner, repo):
    data = gh_get(f"/repos/{owner}/{repo}/traffic/clones")
    return data or {}


def fetch_referrers(owner, repo):
    data = gh_get(f"/repos/{owner}/{repo}/traffic/popular/referrers")
    return data or []


def total_downloads(releases):
    total = 0
    for rel in releases:
        for asset in rel.get("assets", []):
            total += asset.get("download_count", 0)
    return total


def fmt_num(n):
    if n is None:
        return "—"
    return f"{n:,}"


def fmt_date(iso):
    try:
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
        return dt.strftime("%b %d, %Y")
    except Exception:
        return iso


def build_html(report_date, endpoint_releases, dist_releases,
               views, clones, referrers):

    latest_version = dist_releases[0]["tag_name"] if dist_releases else (
        endpoint_releases[0]["tag_name"] if endpoint_releases else "—"
    )
    latest_published = fmt_date(dist_releases[0]["published_at"]) if dist_releases else (
        fmt_date(endpoint_releases[0]["published_at"]) if endpoint_releases else "—"
    )

    total_dl = total_downloads(dist_releases) if dist_releases else None
    endpoint_dl = total_downloads(endpoint_releases)

    total_views = views.get("count", None)
    unique_views = views.get("uniques", None)
    total_clones = clones.get("count", None)

    def stat_tile(label, value, sub="", color="#4f46e5"):
        return f"""
        <div style="background:#fff;border:1px solid #e5e7eb;border-radius:10px;
                    padding:20px 24px;min-width:160px;flex:1;">
          <div style="font-size:12px;color:#6b7280;text-transform:uppercase;
                      letter-spacing:.05em;font-weight:600;">{label}</div>
          <div style="font-size:28px;font-weight:700;color:{color};margin:8px 0 4px;">{value}</div>
          <div style="font-size:12px;color:#9ca3af;">{sub}</div>
        </div>"""

    def release_row(rel, is_dist=True):
        tag = rel.get("tag_name", "—")
        name = rel.get("name", tag)
        pub = fmt_date(rel.get("published_at", ""))
        dl = sum(a.get("download_count", 0) for a in rel.get("assets", []))
        dl_str = fmt_num(dl) if is_dist else "—"
        badge = "Latest" if rel == (dist_releases[0] if dist_releases else None) else ""
        badge_html = (f'<span style="background:#dcfce7;color:#15803d;font-size:10px;'
                      f'font-weight:600;padding:2px 8px;border-radius:20px;margin-left:6px;">'
                      f'{badge}</span>') if badge else ""
        return f"""
        <tr style="border-bottom:1px solid #f3f4f6;">
          <td style="padding:12px 16px;font-weight:600;color:#111827;">{tag}{badge_html}</td>
          <td style="padding:12px 16px;color:#6b7280;font-size:13px;">{pub}</td>
          <td style="padding:12px 16px;color:#374151;text-align:right;">{dl_str}</td>
        </tr>"""

    endpoint_rows = "".join(release_row(r, is_dist=False) for r in endpoint_releases[:5])
    dist_rows = "".join(release_row(r) for r in dist_releases[:8]) if dist_releases else ""

    ref_rows = ""
    for ref in referrers[:6]:
        src = ref.get("referrer", "—")
        cnt = fmt_num(ref.get("count"))
        uniq = fmt_num(ref.get("uniques"))
        ref_rows += f"""
        <tr style="border-bottom:1px solid #f3f4f6;">
          <td style="padding:10px 16px;color:#374151;">{src}</td>
          <td style="padding:10px 16px;text-align:right;color:#374151;">{cnt}</td>
          <td style="padding:10px 16px;text-align:right;color:#6b7280;">{uniq}</td>
        </tr>"""

    if not ref_rows:
        ref_rows = '<tr><td colspan="3" style="padding:16px;color:#9ca3af;text-align:center;">No referrer data available yet</td></tr>'

    dist_table = f"""
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <thead>
        <tr style="background:#f9fafb;">
          <th style="padding:10px 16px;text-align:left;color:#6b7280;font-weight:600;font-size:12px;text-transform:uppercase;">Version</th>
          <th style="padding:10px 16px;text-align:left;color:#6b7280;font-weight:600;font-size:12px;text-transform:uppercase;">Released</th>
          <th style="padding:10px 16px;text-align:right;color:#6b7280;font-weight:600;font-size:12px;text-transform:uppercase;">Downloads</th>
        </tr>
      </thead>
      <tbody>{dist_rows or '<tr><td colspan="3" style="padding:16px;color:#9ca3af;text-align:center;">No release data — grant repo access to pluks-releases</td></tr>'}</tbody>
    </table>""" if dist_releases else f"""
    <div style="background:#fefce8;border:1px solid #fde68a;border-radius:8px;padding:14px 18px;font-size:13px;color:#92400e;">
      <strong>Setup required:</strong> Add <code>darth-pixit/pluks-releases</code> to this session's allowed repos
      to see installer download counts. The GITHUB_TOKEN in the Action already has access.
    </div>"""

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pluks Analytics — {report_date}</title>
</head>
<body style="margin:0;padding:0;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">
<div style="max-width:640px;margin:0 auto;padding:32px 16px;">

  <!-- Header -->
  <div style="background:linear-gradient(135deg,#4f46e5 0%,#7c3aed 100%);
              border-radius:12px;padding:28px 32px;margin-bottom:24px;color:#fff;">
    <div style="font-size:11px;letter-spacing:.1em;text-transform:uppercase;
                opacity:.7;margin-bottom:6px;">Daily Report</div>
    <h1 style="margin:0 0 4px;font-size:26px;font-weight:700;">Pluks Analytics</h1>
    <div style="opacity:.8;font-size:14px;">{report_date}</div>
  </div>

  <!-- Key Metrics -->
  <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:24px;">
    {stat_tile("Latest Version", latest_version, f"Released {latest_published}", "#059669")}
    {stat_tile("Total Downloads", fmt_num(total_dl) if total_dl is not None else "—",
               "pluks-releases assets", "#4f46e5")}
    {stat_tile("Legacy DLs", fmt_num(endpoint_dl), "pluck-app assets", "#d97706")}
    {stat_tile("Repo Views (14d)", fmt_num(total_views),
               f"{fmt_num(unique_views)} unique", "#0891b2")}
  </div>

  <!-- Traffic -->
  <div style="background:#fff;border:1px solid #e5e7eb;border-radius:10px;
              padding:24px;margin-bottom:20px;">
    <h2 style="margin:0 0 16px;font-size:16px;font-weight:700;color:#111827;">
      Traffic — pluck-app Endpoint (14-day window)
    </h2>
    <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:20px;">
      <div style="flex:1;min-width:120px;text-align:center;padding:14px;
                  background:#f0f9ff;border-radius:8px;">
        <div style="font-size:22px;font-weight:700;color:#0369a1;">{fmt_num(total_views)}</div>
        <div style="font-size:12px;color:#64748b;margin-top:2px;">Page Views</div>
      </div>
      <div style="flex:1;min-width:120px;text-align:center;padding:14px;
                  background:#f0fdf4;border-radius:8px;">
        <div style="font-size:22px;font-weight:700;color:#15803d;">{fmt_num(unique_views)}</div>
        <div style="font-size:12px;color:#64748b;margin-top:2px;">Unique Visitors</div>
      </div>
      <div style="flex:1;min-width:120px;text-align:center;padding:14px;
                  background:#faf5ff;border-radius:8px;">
        <div style="font-size:22px;font-weight:700;color:#7c3aed;">{fmt_num(total_clones)}</div>
        <div style="font-size:12px;color:#64748b;margin-top:2px;">Repo Clones</div>
      </div>
    </div>

    <h3 style="margin:0 0 10px;font-size:13px;font-weight:600;color:#374151;
               text-transform:uppercase;letter-spacing:.05em;">Top Referrers</h3>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <thead>
        <tr style="background:#f9fafb;">
          <th style="padding:8px 16px;text-align:left;color:#6b7280;font-weight:600;font-size:12px;">Source</th>
          <th style="padding:8px 16px;text-align:right;color:#6b7280;font-weight:600;font-size:12px;">Views</th>
          <th style="padding:8px 16px;text-align:right;color:#6b7280;font-weight:600;font-size:12px;">Unique</th>
        </tr>
      </thead>
      <tbody>{ref_rows}</tbody>
    </table>
  </div>

  <!-- Product: Auto-Update Endpoint Releases -->
  <div style="background:#fff;border:1px solid #e5e7eb;border-radius:10px;
              padding:24px;margin-bottom:20px;">
    <h2 style="margin:0 0 4px;font-size:16px;font-weight:700;color:#111827;">
      Product — Release History
    </h2>
    <div style="font-size:13px;color:#6b7280;margin-bottom:16px;">
      Versions served by the legacy auto-update endpoint (pluck-app)
    </div>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <thead>
        <tr style="background:#f9fafb;">
          <th style="padding:10px 16px;text-align:left;color:#6b7280;font-weight:600;font-size:12px;text-transform:uppercase;">Version</th>
          <th style="padding:10px 16px;text-align:left;color:#6b7280;font-weight:600;font-size:12px;text-transform:uppercase;">Published</th>
          <th style="padding:10px 16px;text-align:right;color:#6b7280;font-weight:600;font-size:12px;text-transform:uppercase;">Downloads</th>
        </tr>
      </thead>
      <tbody>{endpoint_rows}</tbody>
    </table>
  </div>

  <!-- Usage: Distribution Downloads -->
  <div style="background:#fff;border:1px solid #e5e7eb;border-radius:10px;
              padding:24px;margin-bottom:20px;">
    <h2 style="margin:0 0 4px;font-size:16px;font-weight:700;color:#111827;">
      Usage — Installer Downloads
    </h2>
    <div style="font-size:13px;color:#6b7280;margin-bottom:16px;">
      Asset download counts from pluks-releases
    </div>
    {dist_table}
  </div>

  <!-- Footer -->
  <div style="text-align:center;font-size:12px;color:#9ca3af;padding:16px 0;">
    Generated by pluck-app analytics workflow &nbsp;·&nbsp;
    <a href="https://github.com/darth-pixit/pluck-app" style="color:#6b7280;">darth-pixit/pluck-app</a>
  </div>
</div>
</body>
</html>"""


def send_email(subject, html_body):
    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = GMAIL_USER
    msg["To"] = RECIPIENT
    msg.attach(MIMEText(html_body, "html"))

    with smtplib.SMTP_SSL("smtp.gmail.com", 465) as server:
        server.login(GMAIL_USER, GMAIL_APP_PASSWORD)
        server.sendmail(GMAIL_USER, RECIPIENT, msg.as_string())
    print(f"Email sent to {RECIPIENT}")


def main():
    now = datetime.now(timezone.utc)
    report_date = now.strftime("%A, %B %d %Y")

    eo, er = REPOS["update_endpoint"]
    dr, drr = REPOS["releases"]

    endpoint_releases = fetch_releases(eo, er)
    dist_releases = fetch_releases(dr, drr)

    views = fetch_traffic_views(eo, er)
    clones = fetch_traffic_clones(eo, er)
    referrers = fetch_referrers(eo, er)

    html = build_html(report_date, endpoint_releases, dist_releases,
                      views, clones, referrers)

    subject = f"Pluks Analytics — {now.strftime('%b %d, %Y')}"
    send_email(subject, html)


if __name__ == "__main__":
    main()
