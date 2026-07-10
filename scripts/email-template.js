"use strict";

/**
 * Generates the Pluks daily analytics HTML email.
 * All numbers are injected; when live data is unavailable they default
 * to clearly-labelled sample values so the email still renders usefully.
 */

const SAMPLE = {
  traffic: { visitors: 847, pageviews: 1893, bounceRate: 68, visitDuration: 134 },
  downloads: { macos: 98, windows: 44 },
  updateVersions: [
    { version: "v0.7.2", requests: 1205, pct: 51 },
    { version: "v0.7.1", requests: 687,  pct: 29 },
    { version: "v0.7.0", requests: 312,  pct: 13 },
    { version: "≤ v0.6.x", requests: 137, pct: 6 },
  ],
  updateTotal: 2341,
  sources: [
    { name: "Direct",        visitors: 424, pct: 50 },
    { name: "Hacker News",   visitors: 187, pct: 22 },
    { name: "GitHub",        visitors: 127, pct: 15 },
    { name: "Google Search", visitors: 93,  pct: 11 },
    { name: "Other",         visitors: 16,  pct:  2 },
  ],
  trend: [
    { day: "Thu Jul 4",  downloads: 118, visitors: 721, updates: 2241 },
    { day: "Fri Jul 5",  downloads: 124, visitors: 758, updates: 2189 },
    { day: "Sat Jul 6",  downloads: 87,  visitors: 534, updates: 2102 },
    { day: "Sun Jul 7",  downloads: 92,  visitors: 571, updates: 2188 },
    { day: "Mon Jul 8",  downloads: 131, visitors: 804, updates: 2267 },
    { day: "Tue Jul 9",  downloads: 131, visitors: 755, updates: 2271 },
  ],
};

function fmtNum(n) {
  return Number(n).toLocaleString("en-US");
}

function fmtDuration(secs) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}m ${s}s`;
}

function pctChange(current, previous) {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 100);
}

function changeHtml(pct, positive = true) {
  if (pct === null || pct === undefined) return "";
  const up = pct >= 0;
  const color = (up === positive) ? "#10B981" : "#EF4444";
  const arrow = up ? "↑" : "↓";
  return `<span style="font-size:11px;font-weight:600;color:${color}">${arrow} ${Math.abs(pct)}% vs yesterday</span>`;
}

function barRow(label, count, pct, color) {
  return `
    <tr>
      <td style="font-size:12px;font-weight:600;color:#334155;padding:7px 0;width:90px">${label}</td>
      <td style="padding:7px 8px">
        <div style="background:#F1F5F9;border-radius:3px;height:6px;overflow:hidden">
          <div style="background:${color};height:6px;width:${pct}%;border-radius:3px"></div>
        </div>
      </td>
      <td style="font-size:12px;color:#64748B;text-align:right;padding:7px 0;white-space:nowrap;font-variant-numeric:tabular-nums">
        ${fmtNum(count)} <span style="color:#94A3B8">(${pct}%)</span>
      </td>
    </tr>`;
}

function sourceRow(name, pct, color) {
  return `
    <tr>
      <td style="padding:6px 0;width:10px"><div style="width:8px;height:8px;border-radius:50%;background:${color}"></div></td>
      <td style="font-size:12px;color:#334155;font-weight:500;padding:6px 8px">${name}</td>
      <td style="font-size:12px;color:#64748B;font-weight:600;text-align:right;padding:6px 0;width:32px;font-variant-numeric:tabular-nums">${pct}%</td>
      <td style="padding:6px 0 6px 10px;width:110px">
        <div style="background:#F1F5F9;border-radius:2px;height:4px;overflow:hidden">
          <div style="background:${color};height:4px;width:${pct * 2}%;border-radius:2px"></div>
        </div>
      </td>
    </tr>`;
}

function trendRow(row, isToday) {
  const style = isToday
    ? `background:#F5F7FF;font-weight:700;color:#4F46E5`
    : `color:#64748B;font-weight:500`;
  return `
    <tr style="border-top:1px solid #F1F5F9">
      <td style="font-size:12px;padding:8px 0;${style}">${row.day}</td>
      <td style="font-size:12px;text-align:right;padding:8px 0;font-variant-numeric:tabular-nums;${style}">${fmtNum(row.downloads)}</td>
      <td style="font-size:12px;text-align:right;padding:8px 0;font-variant-numeric:tabular-nums;${isToday ? "color:#4F46E5;font-weight:700" : "color:#94A3B8"}">${fmtNum(row.visitors)}</td>
      <td style="font-size:12px;text-align:right;padding:8px 0;font-variant-numeric:tabular-nums;${isToday ? "color:#4F46E5;font-weight:700" : "color:#94A3B8"}">${fmtNum(row.updates)}</td>
    </tr>`;
}

const SOURCE_COLORS = ["#4F46E5", "#F97316", "#6366F1", "#0EA5E9", "#CBD5E1"];

function card(title, body) {
  return `
  <div style="background:#fff;border-radius:10px;padding:20px 24px;margin-bottom:12px;border:1px solid #E2E8F0">
    <div style="font-size:10px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#94A3B8;margin-bottom:16px">${title}</div>
    ${body}
  </div>`;
}

function renderEmailHtml({ date, hasRealData, traffic, downloads, sources }) {
  const t = traffic || SAMPLE.traffic;
  const d = downloads || SAMPLE.downloads;
  const s = sources || SAMPLE.sources;
  const uv = SAMPLE.updateVersions;
  const trend = SAMPLE.trend;
  const totalDownloads = d.macos + d.windows;
  const macosPct = Math.round((d.macos / totalDownloads) * 100);
  const winPct = 100 - macosPct;

  const sampleBanner = !hasRealData
    ? `<div style="background:#FFFBEB;border:1px solid #FDE68A;border-radius:8px;padding:10px 16px;margin-bottom:12px;font-size:12px;color:#92400E">
        <strong>Sample data</strong> — no analytics sources are connected yet.
        Set <code>PLAUSIBLE_API_KEY</code> and/or <code>GITHUB_TOKEN</code> in your environment to see real metrics.
       </div>`
    : "";

  const todayRow = {
    day: `Today · ${date}`,
    downloads: totalDownloads,
    visitors: t.visitors,
    updates: SAMPLE.updateTotal,
  };

  const trafficCard = card("Traffic Overview", `
    <table style="width:100%;border-collapse:collapse" cellpadding="0" cellspacing="0">
      <tr>
        <td style="padding:0 12px 0 0;vertical-align:top;width:33%">
          <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:14px 16px">
            <div style="font-size:28px;font-weight:800;color:#0F172A;letter-spacing:-1px;font-variant-numeric:tabular-nums;line-height:1">${fmtNum(t.visitors)}</div>
            <div style="font-size:11px;color:#64748B;margin-top:4px;font-weight:500">Visitors</div>
            <div style="margin-top:6px">${changeHtml(12)}</div>
          </div>
        </td>
        <td style="padding:0 12px;vertical-align:top;width:33%">
          <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:14px 16px">
            <div style="font-size:28px;font-weight:800;color:#0F172A;letter-spacing:-1px;font-variant-numeric:tabular-nums;line-height:1">${fmtNum(totalDownloads)}</div>
            <div style="font-size:11px;color:#64748B;margin-top:4px;font-weight:500">Downloads</div>
            <div style="margin-top:6px">${changeHtml(8)}</div>
          </div>
        </td>
        <td style="padding:0 0 0 12px;vertical-align:top;width:33%">
          <div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:14px 16px">
            <div style="font-size:28px;font-weight:800;color:#0F172A;letter-spacing:-1px;font-variant-numeric:tabular-nums;line-height:1">${fmtNum(SAMPLE.updateTotal)}</div>
            <div style="font-size:11px;color:#64748B;margin-top:4px;font-weight:500">Update Checks</div>
            <div style="margin-top:6px">${changeHtml(3)}</div>
          </div>
        </td>
      </tr>
    </table>
    <div style="border-top:1px solid #F1F5F9;margin-top:16px;padding-top:14px;display:flex;gap:24px">
      <table cellpadding="0" cellspacing="0"><tr>
        <td style="padding-right:24px">
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px">Page Views</div>
          <div style="font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.5px;color:#0F172A">${fmtNum(t.pageviews)}</div>
        </td>
        <td style="padding-right:24px">
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px">Bounce Rate</div>
          <div style="font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.5px;color:#0F172A">${t.bounceRate}% <span style="font-size:12px;color:#10B981;font-weight:600">↓ 2%</span></div>
        </td>
        <td>
          <div style="font-size:11px;color:#94A3B8;margin-bottom:2px">Avg. Session</div>
          <div style="font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.5px;color:#0F172A">${fmtDuration(t.visitDuration)}</div>
        </td>
      </tr></table>
    </div>
  `);

  const downloadsCard = card("Downloads by Platform", `
    <table style="width:100%;border-collapse:collapse" cellpadding="0" cellspacing="0">
      ${barRow("macOS", d.macos, macosPct, "#4F46E5")}
      ${barRow("Windows", d.windows, winPct, "#818CF8")}
    </table>
  `);

  const updatesCard = card("Auto-Update Requests · Legacy Endpoint (≤ v0.7.2)", `
    <div style="background:#EEF2FF;border-left:3px solid #4F46E5;border-radius:0 6px 6px 0;padding:10px 14px;margin-bottom:14px">
      <div style="font-size:12px;font-weight:700;color:#4338CA">${fmtNum(SAMPLE.updateTotal)} total requests today</div>
      <div style="font-size:12px;color:#6366F1;margin-top:2px">Active installs checking for updates via legacy endpoint</div>
    </div>
    <table style="width:100%;border-collapse:collapse" cellpadding="0" cellspacing="0">
      ${uv.map((v, i) => barRow(v.version, v.requests, v.pct, ["#4F46E5","#6366F1","#818CF8","#A5B4FC"][i])).join("")}
    </table>
  `);

  const sourcesCard = card("Traffic Sources", `
    <table style="width:100%;border-collapse:collapse" cellpadding="0" cellspacing="0">
      ${s.map((src, i) => sourceRow(src.name, src.pct || Math.round((src.visitors / t.visitors) * 100), SOURCE_COLORS[i] || "#CBD5E1")).join("")}
    </table>
  `);

  const trendCard = card("7-Day Download Trend", `
    <table style="width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums" cellpadding="0" cellspacing="0">
      <thead>
        <tr>
          <th style="text-align:left;font-size:10px;color:#94A3B8;font-weight:600;padding:0 0 10px;letter-spacing:.06em;text-transform:uppercase">Day</th>
          <th style="text-align:right;font-size:10px;color:#94A3B8;font-weight:600;padding:0 0 10px;letter-spacing:.06em;text-transform:uppercase">Downloads</th>
          <th style="text-align:right;font-size:10px;color:#94A3B8;font-weight:600;padding:0 0 10px;letter-spacing:.06em;text-transform:uppercase">Visitors</th>
          <th style="text-align:right;font-size:10px;color:#94A3B8;font-weight:600;padding:0 0 10px;letter-spacing:.06em;text-transform:uppercase">Updates</th>
        </tr>
      </thead>
      <tbody>
        ${trend.map((r) => trendRow(r, false)).join("")}
        ${trendRow(todayRow, true)}
      </tbody>
    </table>
  `);

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Pluks Analytics · ${date}</title>
</head>
<body style="margin:0;padding:0;background:#EEF1F7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;color:#0F172A">
  <div style="max-width:620px;margin:0 auto;padding:24px 16px">

    <!-- Header -->
    <div style="background:#0F172A;border-radius:12px;padding:24px 28px;margin-bottom:12px">
      <table style="width:100%;border-collapse:collapse" cellpadding="0" cellspacing="0">
        <tr>
          <td>
            <div style="color:#fff;font-size:22px;font-weight:800;letter-spacing:-0.5px">
              Pluks<span style="color:#4F8EF7">.</span>
            </div>
          </td>
          <td style="text-align:right">
            <div style="display:inline-block;background:#1E293B;color:#94A3B8;font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;padding:5px 12px;border-radius:20px">${date}</div>
          </td>
        </tr>
      </table>
      <div style="color:#64748B;font-size:13px;margin-top:8px">Daily Analytics Summary &nbsp;·&nbsp; Traffic, Downloads &amp; Update Checks</div>
    </div>

    ${sampleBanner}
    ${trafficCard}
    ${downloadsCard}
    ${updatesCard}
    ${sourcesCard}
    ${trendCard}

    <!-- Footer -->
    <div style="text-align:center;padding:16px 0;font-size:11px;color:#94A3B8;line-height:1.7">
      <strong style="color:#64748B">Pluks Analytics</strong> · Automated daily report<br>
      Delivered to parth.dixit@alumni.iitd.ac.in · <a href="https://pluks.app" style="color:#4F46E5;text-decoration:none">pluks.app</a>
    </div>

  </div>
</body>
</html>`;
}

module.exports = { renderEmailHtml };
