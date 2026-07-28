#!/usr/bin/env node
/**
 * Pluks Daily Analytics Digest
 *
 * Queries PostHog for the past 48 h (today vs yesterday) and emails
 * a formatted HTML dashboard to RECIPIENT_EMAIL via Gmail SMTP.
 *
 * Required environment variables:
 *   POSTHOG_PERSONAL_API_KEY  – PostHog personal API key (phx_...)
 *   POSTHOG_PROJECT_ID        – Numeric project ID from the PostHog URL
 *   GMAIL_USER                – Gmail/Workspace address to send FROM
 *   GMAIL_APP_PASSWORD        – 16-char App Password (myaccount.google.com/apppasswords)
 *
 * Optional:
 *   POSTHOG_HOST              – defaults to https://us.i.posthog.com
 *   RECIPIENT_EMAIL           – defaults to parth.dixit@alumni.iitd.ac.in
 *   RELEASES_REPO             – GitHub "owner/repo" for release download counts
 *   GITHUB_TOKEN              – auto-injected in Actions; needed for RELEASES_REPO
 *   DRY_RUN                   – write digest-preview.html instead of sending email
 */

import nodemailer from 'nodemailer';
import { writeFileSync } from 'fs';

// ── Config ─────────────────────────────────────────────────────────────────

const POSTHOG_HOST  = process.env.POSTHOG_HOST || 'https://us.i.posthog.com';
const PH_KEY        = process.env.POSTHOG_PERSONAL_API_KEY;
const PH_PROJECT    = process.env.POSTHOG_PROJECT_ID;
const GMAIL_USER    = process.env.GMAIL_USER;
const GMAIL_PASS    = process.env.GMAIL_APP_PASSWORD;
const RECIPIENT     = process.env.RECIPIENT_EMAIL || 'parth.dixit@alumni.iitd.ac.in';
const RELEASES_REPO = process.env.RELEASES_REPO;
const GITHUB_TOKEN  = process.env.GITHUB_TOKEN;
const DRY_RUN       = !!process.env.DRY_RUN;

const REQUIRED = DRY_RUN
  ? { POSTHOG_PERSONAL_API_KEY: PH_KEY, POSTHOG_PROJECT_ID: PH_PROJECT }
  : { POSTHOG_PERSONAL_API_KEY: PH_KEY, POSTHOG_PROJECT_ID: PH_PROJECT, GMAIL_USER, GMAIL_APP_PASSWORD: GMAIL_PASS };

for (const [k, v] of Object.entries(REQUIRED)) {
  if (!v) { console.error(`Missing env var: ${k}`); process.exit(1); }
}

// ── Bot exclusion ───────────────────────────────────────────────────────────

const DC_POSTALS = `'60602','95141','22747','23917','82010','85036','50307'`;
const REAL_TRAFFIC = `(properties.traffic_class IS NULL
        AND (properties.$geoip_postal_code IS NULL
             OR properties.$geoip_postal_code NOT IN (${DC_POSTALS})))`;

// ── PostHog HogQL helper ────────────────────────────────────────────────────

async function hogql(query) {
  const res = await fetch(`${POSTHOG_HOST}/api/projects/${PH_PROJECT}/query/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${PH_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query: query.trim() } }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`PostHog query failed (${res.status}): ${body}`);
  }
  const json = await res.json();
  const cols = json.columns ?? [];
  return (json.results ?? []).map(row => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}

// ── GitHub Releases helper ──────────────────────────────────────────────────

async function fetchGithubReleases() {
  if (!RELEASES_REPO) return null;
  const headers = { Accept: 'application/vnd.github+json' };
  if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${RELEASES_REPO}/releases?per_page=10`, { headers });
  if (!res.ok) {
    console.warn(`GitHub Releases API returned ${res.status} — skipping section`);
    return null;
  }
  const releases = await res.json();
  return releases.map(r => ({
    tag: r.tag_name,
    name: r.name || r.tag_name,
    publishedAt: r.published_at,
    prerelease: r.prerelease,
    totalDownloads: r.assets.reduce((s, a) => s + a.download_count, 0),
    assets: r.assets.map(a => ({ name: a.name, downloads: a.download_count })),
  }));
}

// ── Data fetching ───────────────────────────────────────────────────────────

async function fetchMetrics() {
  console.log('Querying PostHog…');

  const [
    traffic, product, usage, platforms, surfaces, smartPaste, dau, wau, website, onboarding, releases,
  ] = await Promise.all([

    hogql(`
      SELECT event,
        countIf(toDate(timestamp) = today())     AS today,
        countIf(toDate(timestamp) = yesterday()) AS yesterday
      FROM events
      WHERE event IN ('app_installed','app_launched','app_updated')
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY event
    `),

    hogql(`
      SELECT event,
        countIf(toDate(timestamp) = today())     AS today,
        countIf(toDate(timestamp) = yesterday()) AS yesterday
      FROM events
      WHERE event IN (
        'panel_opened','history_item_clicked','history_searched',
        'history_item_pasted_keyboard','history_item_deleted','history_cleared',
        'smart_paste_used'
      )
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY event
    `),

    hogql(`
      SELECT event,
        countIf(toDate(timestamp) = today())     AS today,
        countIf(toDate(timestamp) = yesterday()) AS yesterday
      FROM events
      WHERE event IN (
        'selection_captured','selection_capture_failed',
        'error_uncaught_js','error_tauri_invoke_failed','error_rust_panic'
      )
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY event
    `),

    hogql(`
      SELECT properties.os_platform AS platform,
        countIf(toDate(timestamp) = today())     AS launches,
        countIf(toDate(timestamp) = yesterday()) AS launches_yesterday
      FROM events
      WHERE event = 'app_launched'
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY platform ORDER BY launches DESC
    `),

    hogql(`
      SELECT properties.surface AS surface,
        countIf(toDate(timestamp) = today())     AS events,
        countIf(toDate(timestamp) = yesterday()) AS events_yesterday
      FROM events
      WHERE timestamp >= now() - INTERVAL 2 DAY
        AND properties.surface IS NOT NULL AND properties.surface != ''
        AND ${REAL_TRAFFIC}
      GROUP BY surface ORDER BY events DESC
    `),

    hogql(`
      SELECT properties.kind AS kind,
        countIf(toDate(timestamp) = today()) AS uses
      FROM events
      WHERE event = 'smart_paste_used'
        AND timestamp >= now() - INTERVAL 1 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY kind ORDER BY uses DESC LIMIT 8
    `),

    hogql(`
      SELECT
        countIf(day = today())     AS dau_today,
        countIf(day = yesterday()) AS dau_yesterday
      FROM (
        SELECT DISTINCT distinct_id, toDate(timestamp) AS day
        FROM events
        WHERE event = 'app_launched'
          AND timestamp >= now() - INTERVAL 2 DAY
          AND ${REAL_TRAFFIC}
      )
    `),

    hogql(`
      SELECT count() AS wau
      FROM (
        SELECT DISTINCT distinct_id
        FROM events
        WHERE event = 'app_launched'
          AND timestamp >= now() - INTERVAL 7 DAY
          AND ${REAL_TRAFFIC}
      )
    `),

    hogql(`
      SELECT event,
        countIf(toDate(timestamp) = today())     AS today,
        countIf(toDate(timestamp) = yesterday()) AS yesterday
      FROM events
      WHERE event IN (
        '$pageview','download_clicked',
        'download_modal_opened','download_modal_submitted',
        'demo_interacted','demo_completed','feedback_submitted'
      )
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY event
    `),

    hogql(`
      SELECT event,
        countIf(toDate(timestamp) = today())     AS today,
        countIf(toDate(timestamp) = yesterday()) AS yesterday
      FROM events
      WHERE event IN (
        'onboarding_started','onboarding_completed',
        'activation_started','activation_completed',
        'permission_granted','permission_denied_or_skipped'
      )
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY event
    `),

    fetchGithubReleases(),
  ]);

  return { traffic, product, usage, platforms, surfaces, smartPaste, dau, wau, website, onboarding, releases };
}

// ── Formatting helpers ──────────────────────────────────────────────────────

const num = n => (n ?? 0).toLocaleString();
const pct = (n, d) => !d ? '—' : ((n / d) * 100).toFixed(0) + '%';

function delta(today, yesterday) {
  const t = today ?? 0, y = yesterday ?? 0;
  if (y === 0) return { pct: null, dir: 'neutral' };
  const p = ((t - y) / y) * 100;
  return { pct: Math.abs(p).toFixed(1), dir: p > 2 ? 'up' : p < -2 ? 'down' : 'neutral' };
}

const row = (rows, event) => rows.find(r => r.event === event) ?? { event, today: 0, yesterday: 0 };

function deltaColor(d, invert = false) {
  if (d.dir === 'up') return invert ? '#ef4444' : '#10b981';
  if (d.dir === 'down') return invert ? '#10b981' : '#ef4444';
  return '#6b7280';
}

const deltaArrow = d => d.dir === 'up' ? '↑' : d.dir === 'down' ? '↓' : '→';

// ── HTML components ─────────────────────────────────────────────────────────

const sectionHeader = title =>
  `<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:2px;color:#52525b;margin:28px 0 10px;">${title}</div>`;

function card(label, value, d, invert = false) {
  const color = deltaColor(d, invert);
  const badge = d.pct !== null
    ? `<div style="font-size:11px;color:${color};margin-top:5px;">${deltaArrow(d)} ${d.pct}% vs yesterday</div>`
    : `<div style="font-size:11px;color:#3f3f46;margin-top:5px;">— new today</div>`;
  return `
    <td style="width:33%;padding:0 4px;">
      <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;padding:18px 16px;">
        <div style="font-size:11px;font-weight:600;color:#52525b;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">${label}</div>
        <div style="font-size:30px;font-weight:700;color:#f4f4f5;letter-spacing:-1.5px;">${value}</div>
        ${badge}
      </div>
    </td>`;
}

function tableRow(label, today, yesterday, invert = false) {
  const d = delta(today, yesterday);
  const color = deltaColor(d, invert);
  const badge = d.pct !== null
    ? `<span style="color:${color};font-size:11px;">${deltaArrow(d)} ${d.pct}%</span>`
    : `<span style="color:#3f3f46;font-size:11px;">—</span>`;
  return `
    <tr>
      <td style="padding:10px 14px;font-size:12px;color:#a1a1aa;border-bottom:1px solid #1c1c1e;">${label}</td>
      <td style="padding:10px 14px;font-size:12px;font-weight:600;color:#f4f4f5;text-align:right;border-bottom:1px solid #1c1c1e;font-variant-numeric:tabular-nums;">${num(today)}</td>
      <td style="padding:10px 14px;font-size:12px;color:#52525b;text-align:right;border-bottom:1px solid #1c1c1e;font-variant-numeric:tabular-nums;">${num(yesterday)}</td>
      <td style="padding:10px 14px;text-align:right;border-bottom:1px solid #1c1c1e;">${badge}</td>
    </tr>`;
}

function funnelRow(label, today, yesterday, rate) {
  const d = delta(today, yesterday);
  const color = deltaColor(d);
  const badge = d.pct !== null
    ? `<span style="color:${color};font-size:11px;">${deltaArrow(d)} ${d.pct}%</span>`
    : `<span style="color:#3f3f46;font-size:11px;">—</span>`;
  return `
    <tr>
      <td style="padding:10px 14px;font-size:12px;color:#a1a1aa;border-bottom:1px solid #1c1c1e;">${label}</td>
      <td style="padding:10px 14px;font-size:12px;font-weight:600;color:#f4f4f5;text-align:right;border-bottom:1px solid #1c1c1e;font-variant-numeric:tabular-nums;">${num(today)}</td>
      <td style="padding:10px 14px;font-size:12px;color:#52525b;text-align:right;border-bottom:1px solid #1c1c1e;font-variant-numeric:tabular-nums;">${num(yesterday)}</td>
      <td style="padding:10px 14px;text-align:right;border-bottom:1px solid #1c1c1e;">${badge}</td>
      <td style="padding:10px 14px;font-size:12px;font-weight:600;color:#8b5cf6;text-align:right;border-bottom:1px solid #1c1c1e;">${rate}</td>
    </tr>`;
}

function barChart(items, total, colors, labelKey, valueKey) {
  const segments = items.map(item => {
    const key = (item[labelKey] || '').toLowerCase();
    const val = item[valueKey] || 0;
    const p = (val / total) * 100;
    return `<div style="display:inline-block;width:${p.toFixed(1)}%;height:8px;background:${colors[key] || '#374151'};"></div>`;
  }).join('');

  const legend = items.map(item => {
    const key = (item[labelKey] || '').toLowerCase();
    const val = item[valueKey] || 0;
    const p = ((val / total) * 100).toFixed(0);
    return `
      <td style="text-align:center;padding:0 8px;">
        <div style="width:8px;height:8px;border-radius:50%;background:${colors[key] || '#374151'};display:inline-block;margin-right:4px;vertical-align:middle;"></div>
        <span style="font-size:11px;color:#52525b;vertical-align:middle;">${item[labelKey] || 'unknown'}</span>
        <div style="font-size:13px;font-weight:600;color:#f4f4f5;margin-top:4px;font-variant-numeric:tabular-nums;">${num(val)} <span style="font-size:11px;color:#52525b;font-weight:400;">(${p}%)</span></div>
      </td>`;
  }).join('');

  return `
    <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;padding:16px;">
      <div style="height:8px;border-radius:4px;overflow:hidden;background:#27272a;margin-bottom:14px;">${segments}</div>
      <table width="100%" cellpadding="0" cellspacing="0"><tr>${legend}</tr></table>
    </div>`;
}

// ── HTML template ───────────────────────────────────────────────────────────

function buildHtml(metrics) {
  const { traffic, product, usage, platforms, surfaces, smartPaste, dau, wau, website, onboarding, releases } = metrics;

  const dateStr = new Date().toLocaleDateString('en-IN', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Kolkata',
  });

  const launches   = row(traffic, 'app_launched');
  const installs   = row(traffic, 'app_installed');
  const updates    = row(traffic, 'app_updated');
  const panels     = row(product, 'panel_opened');
  const histClicks = row(product, 'history_item_clicked');
  const searches   = row(product, 'history_searched');
  const pastes     = row(product, 'history_item_pasted_keyboard');
  const deletes    = row(product, 'history_item_deleted');
  const clears     = row(product, 'history_cleared');
  const smartTotal = row(product, 'smart_paste_used');
  const selections = row(usage,   'selection_captured');
  const capFails   = row(usage,   'selection_capture_failed');
  const jsErrors   = row(usage,   'error_uncaught_js');
  const tauriErrs  = row(usage,   'error_tauri_invoke_failed');
  const rustPanics = row(usage,   'error_rust_panic');
  const pageviews  = row(website, '$pageview');
  const dlClicked  = row(website, 'download_clicked');
  const dlModal    = row(website, 'download_modal_opened');
  const dlSubmit   = row(website, 'download_modal_submitted');
  const demoInt    = row(website, 'demo_interacted');
  const demoComp   = row(website, 'demo_completed');
  const feedback   = row(website, 'feedback_submitted');
  const onbStart   = row(onboarding, 'onboarding_started');
  const onbDone    = row(onboarding, 'onboarding_completed');
  const actStart   = row(onboarding, 'activation_started');
  const actDone    = row(onboarding, 'activation_completed');
  const permGrant  = row(onboarding, 'permission_granted');
  const permDeny   = row(onboarding, 'permission_denied_or_skipped');

  const dauToday   = dau[0]?.dau_today ?? 0;
  const dauYest    = dau[0]?.dau_yesterday ?? 0;
  const wauVal     = wau[0]?.wau ?? 0;
  const dauDelta   = delta(dauToday, dauYest);
  const stickiness = wauVal > 0 ? ((dauToday / wauVal) * 100).toFixed(0) + '%' : '—';

  const totalErrors     = (jsErrors.today ?? 0) + (tauriErrs.today ?? 0) + (rustPanics.today ?? 0);
  const totalErrorsYest = (jsErrors.yesterday ?? 0) + (tauriErrs.yesterday ?? 0) + (rustPanics.yesterday ?? 0);

  const platformTotal = platforms.reduce((s, r) => s + (r.launches ?? 0), 0) || 1;
  const surfaceTotal  = surfaces.reduce((s, r) => s + (r.events ?? 0), 0) || 1;
  const smartN        = smartPaste.reduce((s, r) => s + (r.uses ?? 0), 0) || 1;

  const PLAT_COLORS = { macos: '#34d399', windows: '#60a5fa', linux: '#f59e0b', unknown: '#52525b' };
  const SURF_COLORS = { app: '#34d399', ext: '#a78bfa', web: '#fb923c', unknown: '#52525b' };

  const captureSuccessRate = (selections.today + capFails.today) > 0
    ? ((selections.today / (selections.today + capFails.today)) * 100).toFixed(1)
    : null;

  const pulseItems = [
    { label: 'DAU',        value: num(dauToday),       sub: dauDelta.pct ? `${deltaArrow(dauDelta)} ${dauDelta.pct}%` : '—',                                                                                       color: deltaColor(dauDelta) },
    { label: 'WAU',        value: num(wauVal),          sub: 'rolling 7d',                                                                                                                                          color: '#52525b' },
    { label: 'Stickiness', value: stickiness,           sub: 'DAU / WAU',                                                                                                                                           color: '#52525b' },
    { label: 'Launches',   value: num(launches.today),  sub: delta(launches.today, launches.yesterday).pct ? `${deltaArrow(delta(launches.today, launches.yesterday))} ${delta(launches.today, launches.yesterday).pct}%` : '—', color: deltaColor(delta(launches.today, launches.yesterday)) },
    { label: 'Installs',   value: num(installs.today),  sub: 'today',                                                                                                                                               color: '#52525b' },
    { label: 'Errors',     value: num(totalErrors),     sub: delta(totalErrors, totalErrorsYest).pct ? `${deltaArrow(delta(totalErrors, totalErrorsYest))} ${delta(totalErrors, totalErrorsYest).pct}%` : '—',     color: deltaColor(delta(totalErrors, totalErrorsYest), true) },
  ];

  const pulseRow = pulseItems.map(p => `
    <td style="padding:0 4px;width:16.6%;">
      <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;padding:14px 10px;text-align:center;">
        <div style="font-size:10px;font-weight:600;color:#52525b;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;">${p.label}</div>
        <div style="font-size:20px;font-weight:700;color:#f4f4f5;letter-spacing:-0.8px;">${p.value}</div>
        <div style="font-size:10px;color:${p.color};margin-top:3px;">${p.sub}</div>
      </div>
    </td>`).join('');

  const smartPasteRows = smartPaste.length > 0
    ? smartPaste.map(r => `
      <tr>
        <td style="padding:8px 14px;font-size:12px;color:#a1a1aa;border-bottom:1px solid #1c1c1e;">${r.kind || 'unknown'}</td>
        <td style="padding:8px 14px;font-size:12px;font-weight:600;color:#f4f4f5;text-align:right;border-bottom:1px solid #1c1c1e;font-variant-numeric:tabular-nums;">${num(r.uses)}</td>
        <td style="padding:8px 14px;font-size:12px;color:#52525b;text-align:right;border-bottom:1px solid #1c1c1e;">${((r.uses / smartN) * 100).toFixed(0)}%</td>
      </tr>`).join('')
    : `<tr><td colspan="3" style="padding:16px;text-align:center;color:#3f3f46;font-size:12px;">No smart paste events today</td></tr>`;

  const releasesSection = releases?.length > 0 ? `
    ${sectionHeader('Release Downloads')}
    <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;overflow:hidden;">
      <table width="100%" cellpadding="0" cellspacing="0">
        <thead><tr style="border-bottom:1px solid #27272a;">
          <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Release</th>
          <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Downloads</th>
          <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Published</th>
        </tr></thead>
        <tbody>
          ${releases.slice(0, 8).map(r => {
            const pub = new Date(r.publishedAt).toLocaleDateString('en-IN', { month: 'short', day: 'numeric', year: 'numeric' });
            return `<tr>
              <td style="padding:10px 14px;font-size:12px;color:#d4d4d8;border-bottom:1px solid #1c1c1e;">${r.name}${r.prerelease ? ' <span style="font-size:10px;color:#f59e0b;background:#1c1200;border-radius:3px;padding:1px 5px;">pre</span>' : ''}</td>
              <td style="padding:10px 14px;font-size:12px;font-weight:600;color:#34d399;text-align:right;border-bottom:1px solid #1c1c1e;font-variant-numeric:tabular-nums;">${num(r.totalDownloads)}</td>
              <td style="padding:10px 14px;font-size:12px;color:#52525b;text-align:right;border-bottom:1px solid #1c1c1e;">${pub}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
      <div style="padding:10px 14px;border-top:1px solid #1c1c1e;">
        <span style="font-size:12px;color:#71717a;">All-time total: </span>
        <span style="font-size:13px;font-weight:700;color:#34d399;">${num(releases.reduce((s, r) => s + r.totalDownloads, 0))}</span>
      </div>
    </div>` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pluks Analytics — ${dateStr}</title>
</head>
<body style="margin:0;padding:0;background:#09090b;color:#e4e4e7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
<div style="max-width:680px;margin:0 auto;padding:20px 16px 40px;">

  <!-- Header -->
  <div style="padding:28px 0 20px;border-bottom:1px solid #1c1c1e;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td><div style="font-size:20px;font-weight:700;color:#f4f4f5;letter-spacing:-0.4px;">plu<span style="color:#34d399;">ks</span><span style="font-weight:300;color:#52525b;margin-left:6px;font-size:16px;">/ analytics</span></div></td>
      <td style="text-align:right;"><div style="font-size:12px;color:#52525b;font-weight:500;">${dateStr}</div><div style="font-size:11px;color:#3f3f46;margin-top:2px;">09:00 IST · Daily Digest</div></td>
    </tr></table>
  </div>

  <!-- Pulse row -->
  ${sectionHeader('At a glance')}
  <table width="100%" cellpadding="0" cellspacing="0"><tr>${pulseRow}</tr></table>

  <!-- Hero: DAU + WAU + Stickiness -->
  <div style="margin:20px 0;">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="width:50%;padding-right:5px;">
        <div style="background:linear-gradient(135deg,#0d2318 0%,#111 100%);border:1px solid #1a3527;border-radius:8px;padding:24px;text-align:center;">
          <div style="font-size:10px;font-weight:700;color:#4d7a62;text-transform:uppercase;letter-spacing:2px;margin-bottom:8px;">Daily Active Users</div>
          <div style="font-size:52px;font-weight:800;color:#34d399;letter-spacing:-2px;">${num(dauToday)}</div>
          ${dauDelta.pct !== null
            ? `<div style="font-size:12px;color:${deltaColor(dauDelta)};margin-top:4px;">${deltaArrow(dauDelta)} ${dauDelta.pct}% vs yesterday (${num(dauYest)})</div>`
            : `<div style="font-size:12px;color:#3f3f46;margin-top:4px;">first data point</div>`}
        </div>
      </td>
      <td style="width:25%;padding:0 3px;">
        <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;padding:20px 12px;text-align:center;height:100%;box-sizing:border-box;">
          <div style="font-size:10px;font-weight:700;color:#52525b;text-transform:uppercase;letter-spacing:2px;margin-bottom:8px;">WAU</div>
          <div style="font-size:32px;font-weight:800;color:#a78bfa;letter-spacing:-1px;">${num(wauVal)}</div>
          <div style="font-size:11px;color:#3f3f46;margin-top:4px;">rolling 7d</div>
        </div>
      </td>
      <td style="width:25%;padding-left:2px;">
        <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;padding:20px 12px;text-align:center;height:100%;box-sizing:border-box;">
          <div style="font-size:10px;font-weight:700;color:#52525b;text-transform:uppercase;letter-spacing:2px;margin-bottom:8px;">Stickiness</div>
          <div style="font-size:32px;font-weight:800;color:#fbbf24;letter-spacing:-1px;">${stickiness}</div>
          <div style="font-size:11px;color:#3f3f46;margin-top:4px;">DAU / WAU</div>
        </div>
      </td>
    </tr></table>
  </div>

  <!-- Traffic -->
  ${sectionHeader('Traffic')}
  <table width="100%" cellpadding="0" cellspacing="0"><tr>
    <td style="padding:0 5px 0 0;">${card('App Launches', num(launches.today), delta(launches.today, launches.yesterday))}</td>
    <td style="padding:0 3px;">${card('New Installs', num(installs.today), delta(installs.today, installs.yesterday))}</td>
    <td style="padding:0 0 0 2px;">${card('Auto-Updates', num(updates.today), delta(updates.today, updates.yesterday))}</td>
  </tr></table>

  <!-- Platform breakdown -->
  ${sectionHeader('Platform')}
  ${barChart(platforms, platformTotal, PLAT_COLORS, 'platform', 'launches')}

  <!-- Surface breakdown -->
  ${sectionHeader('Surface')}
  ${barChart(surfaces, surfaceTotal, SURF_COLORS, 'surface', 'events')}

  <!-- Website & Marketing -->
  ${sectionHeader('Website & Marketing')}
  <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;overflow:hidden;">
    <table width="100%" cellpadding="0" cellspacing="0">
      <thead><tr style="border-bottom:1px solid #27272a;">
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Event</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Today</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Yesterday</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Δ</th>
      </tr></thead>
      <tbody>
        ${tableRow('Page views',                pageviews.today,  pageviews.yesterday)}
        ${tableRow('Download button clicked',   dlClicked.today,  dlClicked.yesterday)}
        ${tableRow('Download modal opened',     dlModal.today,    dlModal.yesterday)}
        ${tableRow('Download submitted (lead)', dlSubmit.today,   dlSubmit.yesterday)}
        ${tableRow('Demo interacted',           demoInt.today,    demoInt.yesterday)}
        ${tableRow('Demo completed',            demoComp.today,   demoComp.yesterday)}
        ${tableRow('Feedback submitted',        feedback.today,   feedback.yesterday)}
      </tbody>
    </table>
    ${dlModal.today > 0 ? `<div style="padding:10px 14px;border-top:1px solid #1c1c1e;"><span style="font-size:12px;color:#71717a;">Modal → submission conversion: </span><span style="font-size:13px;font-weight:700;color:#34d399;">${pct(dlSubmit.today, dlModal.today)}</span></div>` : ''}
  </div>

  <!-- Releases (optional) -->
  ${releasesSection}

  <!-- Product -->
  ${sectionHeader('Product')}
  <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;overflow:hidden;">
    <table width="100%" cellpadding="0" cellspacing="0">
      <thead><tr style="border-bottom:1px solid #27272a;">
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Event</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Today</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Yesterday</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Δ</th>
      </tr></thead>
      <tbody>
        ${tableRow('Panel opened',         panels.today,     panels.yesterday)}
        ${tableRow('History item clicked', histClicks.today, histClicks.yesterday)}
        ${tableRow('Keyboard paste',       pastes.today,     pastes.yesterday)}
        ${tableRow('Smart paste used',     smartTotal.today, smartTotal.yesterday)}
        ${tableRow('Searches performed',   searches.today,   searches.yesterday)}
        ${tableRow('Items deleted',        deletes.today,    deletes.yesterday)}
        ${tableRow('History cleared',      clears.today,     clears.yesterday, true)}
      </tbody>
    </table>
  </div>

  ${smartPaste.length > 0 ? `
  <div style="margin-top:10px;background:#18181b;border:1px solid #27272a;border-radius:8px;overflow:hidden;">
    <table width="100%" cellpadding="0" cellspacing="0">
      <thead><tr style="border-bottom:1px solid #27272a;">
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Smart Paste Kind</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Uses</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Share</th>
      </tr></thead>
      <tbody>${smartPasteRows}</tbody>
    </table>
  </div>` : ''}

  <!-- Usage -->
  ${sectionHeader('Usage')}
  <table width="100%" cellpadding="0" cellspacing="0"><tr>
    ${card('Selections Captured', num(selections.today), delta(selections.today, selections.yesterday))}
    ${card('Smart Pastes', num(smartTotal.today), delta(smartTotal.today, smartTotal.yesterday))}
    ${card('Total Errors', num(totalErrors), delta(totalErrors, totalErrorsYest), true)}
  </tr></table>

  ${captureSuccessRate !== null ? `
  <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;padding:12px 14px;margin-top:10px;">
    <span style="font-size:12px;color:#71717a;">Capture success rate: </span>
    <span style="font-size:13px;font-weight:700;color:${parseFloat(captureSuccessRate) >= 95 ? '#34d399' : '#f59e0b'};">${captureSuccessRate}%</span>
    <span style="font-size:12px;color:#3f3f46;margin-left:8px;">(${num(capFails.today)} failed today)</span>
  </div>` : ''}

  ${totalErrors > 0 ? `
  <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;padding:14px;margin-top:10px;">
    <div style="font-size:10px;font-weight:700;color:#52525b;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:10px;">Error breakdown</div>
    <table width="100%" cellpadding="0" cellspacing="0">
      <tr><td style="font-size:12px;color:#a1a1aa;padding:4px 0;">JS errors</td><td style="font-size:12px;font-weight:600;color:#f4f4f5;text-align:right;font-variant-numeric:tabular-nums;">${num(jsErrors.today)}</td></tr>
      <tr><td style="font-size:12px;color:#a1a1aa;padding:4px 0;">Tauri invoke errors</td><td style="font-size:12px;font-weight:600;color:#f4f4f5;text-align:right;font-variant-numeric:tabular-nums;">${num(tauriErrs.today)}</td></tr>
      <tr><td style="font-size:12px;color:#a1a1aa;padding:4px 0;">Rust panics</td><td style="font-size:12px;font-weight:600;color:${rustPanics.today > 0 ? '#ef4444' : '#f4f4f5'};text-align:right;font-variant-numeric:tabular-nums;">${num(rustPanics.today)}</td></tr>
    </table>
  </div>` : ''}

  <!-- Onboarding & Activation -->
  ${sectionHeader('Onboarding & Activation')}
  <div style="background:#18181b;border:1px solid #27272a;border-radius:8px;overflow:hidden;">
    <table width="100%" cellpadding="0" cellspacing="0">
      <thead><tr style="border-bottom:1px solid #27272a;">
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Step</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Today</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Yesterday</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Δ</th>
        <th style="padding:10px 14px;font-size:10px;color:#52525b;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Rate</th>
      </tr></thead>
      <tbody>
        ${funnelRow('Onboarding started',    onbStart.today,  onbStart.yesterday,  pct(onbDone.today, onbStart.today))}
        ${funnelRow('Onboarding completed',  onbDone.today,   onbDone.yesterday,   pct(onbDone.today, onbStart.today))}
        ${funnelRow('Activation started',    actStart.today,  actStart.yesterday,  pct(actDone.today, actStart.today))}
        ${funnelRow('Activation completed',  actDone.today,   actDone.yesterday,   pct(actDone.today, actStart.today))}
        ${funnelRow('Permission granted',    permGrant.today, permGrant.yesterday, pct(permGrant.today, permGrant.today + permDeny.today))}
      </tbody>
    </table>
  </div>

  <!-- Footer -->
  <div style="text-align:center;padding:28px 0 8px;margin-top:28px;border-top:1px solid #18181b;">
    <div style="font-size:11px;color:#3f3f46;line-height:1.8;">
      Pluks Analytics Digest · Scheduled daily at 09:00 IST<br>
      PostHog (bot-filtered) · GitHub Releases${releases ? ' · all-time downloads' : ''}<br>
      <a href="https://pluks.app" style="color:#52525b;text-decoration:none;">pluks.app</a>
    </div>
  </div>

</div>
</body>
</html>`;
}

// ── Email sending ───────────────────────────────────────────────────────────

async function sendEmail(html) {
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: GMAIL_USER, pass: GMAIL_PASS },
  });

  const dateStr = new Date().toLocaleDateString('en-IN', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'Asia/Kolkata',
  });

  await transporter.sendMail({
    from: `Pluks Analytics <${GMAIL_USER}>`,
    to: RECIPIENT,
    subject: `Pluks Analytics — ${dateStr}`,
    html,
    text: 'View this in an HTML email client for the full dashboard.',
  });

  console.log(`✓ Sent to ${RECIPIENT}`);
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const metrics = await fetchMetrics();
  const html = buildHtml(metrics);

  if (DRY_RUN) {
    writeFileSync('digest-preview.html', html);
    console.log('DRY_RUN: wrote digest-preview.html');
  } else {
    await sendEmail(html);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
