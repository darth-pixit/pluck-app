#!/usr/bin/env node
// Fetches Pluks metrics and generates an HTML analytics email.
// Runs as part of .github/workflows/daily-analytics.yml
// Real app analytics (PostHog/Mixpanel/DB) plug in via environment variables.

const https = require("https");

const GITHUB_TOKEN = process.env.GITHUB_TOKEN || "";
const GITHUB_OWNER = "darth-pixit";
const GITHUB_REPO = "pluck-app";
// For cross-repo installer download counts, set RELEASES_REPO_TOKEN (PAT with pluks-releases:read)
const RELEASES_REPO = process.env.RELEASES_REPO || "pluks-releases";

// ─── helpers ────────────────────────────────────────────────────────────────

function ghFetch(path) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: "api.github.com",
      path,
      headers: {
        "User-Agent": "pluks-analytics-bot",
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        Accept: "application/vnd.github+json",
      },
    };
    https
      .get(options, (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            resolve(null);
          }
        });
      })
      .on("error", reject);
  });
}

function formatDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function daysSince(iso) {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso)) / 86400000);
}

function fmtNumber(n) {
  if (n == null) return "—";
  return Number(n).toLocaleString("en-US");
}

// ─── data collection ────────────────────────────────────────────────────────

async function collectData() {
  const today = new Date();
  const sevenDaysAgo = new Date(today - 7 * 86400000).toISOString();

  const [releases, recentCommits, trafficViews, trafficClones, referrers] =
    await Promise.all([
      // Manifest releases live in pluck-app; installer assets live in pluks-releases
      ghFetch(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=5`),
      ghFetch(
        `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/commits?since=${sevenDaysAgo}&per_page=30`
      ),
      ghFetch(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/traffic/views`),
      ghFetch(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/traffic/clones`),
      ghFetch(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/traffic/referrers`),
    ]);

  // Aggregate download counts per release asset
  const releaseRows = Array.isArray(releases)
    ? releases.map((r) => ({
        tag: r.tag_name,
        name: r.name || r.tag_name,
        date: r.published_at,
        downloads: (r.assets || []).reduce((s, a) => s + a.download_count, 0),
        prerelease: r.prerelease,
      }))
    : [];

  const totalDownloads = releaseRows.reduce((s, r) => s + r.downloads, 0);
  const latestRelease = releaseRows[0] || null;

  const views7d = trafficViews?.count ?? null;
  const uniqueVisitors7d = trafficViews?.uniques ?? null;
  const clones7d = trafficClones?.count ?? null;
  const uniqueCloners7d = trafficClones?.uniques ?? null;

  const topReferrers = Array.isArray(referrers)
    ? referrers.slice(0, 5).map((r) => ({
        referrer: r.referrer,
        count: r.count,
        uniques: r.uniques,
      }))
    : [];

  const commitCount7d = Array.isArray(recentCommits) ? recentCommits.length : 0;

  return {
    today,
    latestRelease,
    releaseRows,
    totalDownloads,
    views7d,
    uniqueVisitors7d,
    clones7d,
    uniqueCloners7d,
    topReferrers,
    commitCount7d,
  };
}

// ─── HTML template ───────────────────────────────────────────────────────────

function buildHtml(d) {
  const latestTag = d.latestRelease?.tag ?? "—";
  const latestDate = formatDate(d.latestRelease?.date);
  const latestAge = daysSince(d.latestRelease?.date);
  const dateStr = d.today.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const releaseTableRows = d.releaseRows
    .map(
      (r) => `
    <tr>
      <td style="padding:8px 12px;font-size:13px;color:#1a1a2e;border-bottom:1px solid #eee;">${r.tag}${r.prerelease ? ' <span style="background:#fff3cd;color:#856404;font-size:10px;padding:1px 5px;border-radius:3px;">pre</span>' : ""}</td>
      <td style="padding:8px 12px;font-size:13px;color:#555;border-bottom:1px solid #eee;">${formatDate(r.date)}</td>
      <td style="padding:8px 12px;font-size:13px;font-weight:600;color:#1a1a2e;border-bottom:1px solid #eee;text-align:right;">${fmtNumber(r.downloads)}</td>
    </tr>`
    )
    .join("");

  const referrerRows = d.topReferrers.length
    ? d.topReferrers
        .map(
          (r) => `
    <tr>
      <td style="padding:8px 12px;font-size:13px;color:#1a1a2e;border-bottom:1px solid #eee;">${r.referrer}</td>
      <td style="padding:8px 12px;font-size:13px;color:#555;border-bottom:1px solid #eee;text-align:right;">${fmtNumber(r.count)}</td>
      <td style="padding:8px 12px;font-size:13px;color:#555;border-bottom:1px solid #eee;text-align:right;">${fmtNumber(r.uniques)}</td>
    </tr>`
        )
        .join("")
    : `<tr><td colspan="3" style="padding:12px;font-size:13px;color:#999;text-align:center;">No referrer data available</td></tr>`;

  function statCard(label, value, sub) {
    return `
    <td style="width:25%;padding:0 6px;">
      <div style="background:#f8f9ff;border:1px solid #e8eaf0;border-radius:10px;padding:16px 14px;text-align:center;">
        <div style="font-size:22px;font-weight:700;color:#1a1a2e;line-height:1.1;">${value}</div>
        <div style="font-size:11px;font-weight:600;color:#7c83a0;text-transform:uppercase;letter-spacing:.5px;margin-top:4px;">${label}</div>
        ${sub ? `<div style="font-size:11px;color:#aaa;margin-top:2px;">${sub}</div>` : ""}
      </div>
    </td>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Pluks Daily Analytics · ${dateStr}</title>
</head>
<body style="margin:0;padding:0;background:#f0f2f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">

<table width="100%" cellpadding="0" cellspacing="0" style="background:#f0f2f8;padding:24px 0;">
<tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

  <!-- HEADER -->
  <tr><td style="background:linear-gradient(135deg,#1a1a2e 0%,#16213e 60%,#0f3460 100%);border-radius:14px 14px 0 0;padding:32px 36px 28px;">
    <table width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td>
          <div style="font-size:11px;font-weight:600;color:#a0aec0;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;">Daily Analytics Report</div>
          <div style="font-size:26px;font-weight:800;color:#ffffff;line-height:1.2;">Pluks</div>
          <div style="font-size:13px;color:#718096;margin-top:4px;">${dateStr}</div>
        </td>
        <td align="right" style="vertical-align:top;">
          <div style="background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:10px 14px;display:inline-block;">
            <div style="font-size:10px;color:#718096;text-transform:uppercase;letter-spacing:.5px;">Latest</div>
            <div style="font-size:18px;font-weight:700;color:#63b3ed;margin-top:2px;">${latestTag}</div>
            <div style="font-size:10px;color:#718096;margin-top:2px;">${latestDate}</div>
          </div>
        </td>
      </tr>
    </table>
  </td></tr>

  <!-- STAT CARDS ROW -->
  <tr><td style="background:#ffffff;padding:20px 24px 12px;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      ${statCard("Total Downloads", fmtNumber(d.totalDownloads), "all releases")}
      ${statCard("Repo Views", fmtNumber(d.views7d), "last 7 days")}
      ${statCard("Unique Visitors", fmtNumber(d.uniqueVisitors7d), "last 7 days")}
      ${statCard("Commits", fmtNumber(d.commitCount7d), "last 7 days")}
    </tr></table>
  </td></tr>

  <!-- SECTION: RELEASE DOWNLOADS -->
  <tr><td style="background:#ffffff;padding:16px 24px 4px;">
    <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:.5px;border-bottom:2px solid #e8eaf0;padding-bottom:8px;margin-bottom:0;">Release Downloads</div>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:4px;">
      <tr style="background:#f8f9ff;">
        <th style="padding:8px 12px;font-size:11px;font-weight:600;color:#7c83a0;text-align:left;text-transform:uppercase;letter-spacing:.5px;">Version</th>
        <th style="padding:8px 12px;font-size:11px;font-weight:600;color:#7c83a0;text-align:left;text-transform:uppercase;letter-spacing:.5px;">Released</th>
        <th style="padding:8px 12px;font-size:11px;font-weight:600;color:#7c83a0;text-align:right;text-transform:uppercase;letter-spacing:.5px;">Downloads</th>
      </tr>
      ${releaseTableRows || `<tr><td colspan="3" style="padding:12px;font-size:13px;color:#999;text-align:center;">No releases yet</td></tr>`}
    </table>
  </td></tr>

  <!-- SECTION: TRAFFIC -->
  <tr><td style="background:#ffffff;padding:20px 24px 4px;">
    <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:.5px;border-bottom:2px solid #e8eaf0;padding-bottom:8px;">Traffic — Last 7 Days</div>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:4px;">
      <tr style="background:#f8f9ff;">
        <th style="padding:8px 12px;font-size:11px;font-weight:600;color:#7c83a0;text-align:left;text-transform:uppercase;letter-spacing:.5px;">Source</th>
        <th style="padding:8px 12px;font-size:11px;font-weight:600;color:#7c83a0;text-align:right;text-transform:uppercase;letter-spacing:.5px;">Views</th>
        <th style="padding:8px 12px;font-size:11px;font-weight:600;color:#7c83a0;text-align:right;text-transform:uppercase;letter-spacing:.5px;">Uniques</th>
      </tr>
      ${referrerRows}
    </table>
  </td></tr>

  <!-- SECTION: CLONE ACTIVITY -->
  <tr><td style="background:#ffffff;padding:20px 24px 4px;">
    <div style="font-size:13px;font-weight:700;color:#1a1a2e;text-transform:uppercase;letter-spacing:.5px;border-bottom:2px solid #e8eaf0;padding-bottom:8px;">Clone / Install Activity</div>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;"><tr>
      <td style="width:50%;padding:0 6px 12px 0;">
        <div style="background:#f0fff4;border:1px solid #c6f6d5;border-radius:8px;padding:14px 16px;">
          <div style="font-size:20px;font-weight:700;color:#276749;">${fmtNumber(d.clones7d)}</div>
          <div style="font-size:11px;color:#48bb78;font-weight:600;margin-top:2px;text-transform:uppercase;letter-spacing:.4px;">Clones (7d)</div>
        </div>
      </td>
      <td style="width:50%;padding:0 0 12px 6px;">
        <div style="background:#ebf8ff;border:1px solid #bee3f8;border-radius:8px;padding:14px 16px;">
          <div style="font-size:20px;font-weight:700;color:#2b6cb0;">${fmtNumber(d.uniqueCloners7d)}</div>
          <div style="font-size:11px;color:#4299e1;font-weight:600;margin-top:2px;text-transform:uppercase;letter-spacing:.4px;">Unique Cloners (7d)</div>
        </div>
      </td>
    </tr></table>
  </td></tr>

  <!-- CONNECT MORE ANALYTICS NOTE -->
  <tr><td style="background:#fffbf0;border-top:1px solid #feebc8;border-left:3px solid #f6ad55;padding:14px 24px;">
    <div style="font-size:12px;font-weight:700;color:#c05621;">Connect Product & Usage Analytics</div>
    <div style="font-size:12px;color:#744210;margin-top:4px;line-height:1.5;">
      To add DAU, session counts, feature usage, and funnel metrics, add your analytics platform secrets to the GitHub Action:
      <br/>• <strong>PostHog</strong>: <code style="background:#fff;padding:1px 4px;border-radius:3px;">POSTHOG_API_KEY</code> + <code style="background:#fff;padding:1px 4px;border-radius:3px;">POSTHOG_PROJECT_ID</code>
      <br/>• <strong>Mixpanel</strong>: <code style="background:#fff;padding:1px 4px;border-radius:3px;">MIXPANEL_SECRET</code>
      <br/>• <strong>Database</strong>: <code style="background:#fff;padding:1px 4px;border-radius:3px;">DATABASE_URL</code>
    </div>
  </td></tr>

  <!-- FOOTER -->
  <tr><td style="background:#1a1a2e;border-radius:0 0 14px 14px;padding:18px 36px;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td>
        <div style="font-size:11px;color:#4a5568;">Pluks Analytics · Automated daily report</div>
        <div style="font-size:10px;color:#2d3748;margin-top:2px;">Data from GitHub Releases API · pluks.app</div>
      </td>
      <td align="right">
        <div style="font-size:10px;color:#2d3748;">Latest: <span style="color:#63b3ed;font-weight:600;">${latestTag}</span></div>
        <div style="font-size:10px;color:#2d3748;margin-top:2px;">${latestAge != null ? `${latestAge}d ago` : ""}</div>
      </td>
    </tr></table>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>`;
}

// ─── main ────────────────────────────────────────────────────────────────────

async function main() {
  const data = await collectData();
  const html = buildHtml(data);
  process.stdout.write(html);
}

main().catch((err) => {
  console.error("Report generation failed:", err);
  process.exit(1);
});
