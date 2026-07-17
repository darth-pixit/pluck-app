#!/usr/bin/env node
/**
 * Pluks Daily Analytics Digest
 *
 * Queries PostHog for the past 48 h (today vs yesterday) and emails
 * a formatted HTML dashboard to RECIPIENT_EMAIL.
 *
 * Required environment variables:
 *   POSTHOG_PERSONAL_API_KEY  – PostHog personal API key (phx_...)
 *   POSTHOG_PROJECT_ID        – Numeric project ID from the PostHog URL
 *   GMAIL_USER                – Gmail/Workspace address to send FROM
 *   GMAIL_APP_PASSWORD        – 16-char App Password
 *
 * Optional:
 *   POSTHOG_HOST              – defaults to https://us.i.posthog.com
 *   RECIPIENT_EMAIL           – defaults to parth.dixit@alumni.iitd.ac.in
 *   RELEASES_REPO             – GitHub "owner/repo" for release download counts
 *   GITHUB_TOKEN              – auto-injected in Actions; needed for RELEASES_REPO
 *   DRY_RUN                   – if set, writes HTML to ./digest-preview.html instead of sending
 */

import nodemailer from 'nodemailer';
import { writeFileSync } from 'fs';

// ── Config ────────────────────────────────────────────────────────────────────

const POSTHOG_HOST  = process.env.POSTHOG_HOST || 'https://us.i.posthog.com';
const PH_KEY        = process.env.POSTHOG_PERSONAL_API_KEY;
const PH_PROJECT    = process.env.POSTHOG_PROJECT_ID;
const GMAIL_USER    = process.env.GMAIL_USER;
const GMAIL_PASS    = process.env.GMAIL_APP_PASSWORD;
const RECIPIENT     = process.env.RECIPIENT_EMAIL || 'parth.dixit@alumni.iitd.ac.in';
const RELEASES_REPO = process.env.RELEASES_REPO;
const GITHUB_TOKEN  = process.env.GITHUB_TOKEN;
const DRY_RUN       = Boolean(process.env.DRY_RUN);

if (DRY_RUN) {
  console.log('DRY_RUN mode — will write digest-preview.html instead of sending email');
}

const REQUIRED = {
  POSTHOG_PERSONAL_API_KEY: PH_KEY,
  POSTHOG_PROJECT_ID: PH_PROJECT,
  ...(!DRY_RUN && { GMAIL_USER, GMAIL_APP_PASSWORD: GMAIL_PASS }),
};
for (const [k, v] of Object.entries(REQUIRED)) {
  if (!v) { console.error(`Missing env var: ${k}`); process.exit(1); }
}

// ── Bot exclusion ─────────────────────────────────────────────────────────────
// traffic_class covers events after 2026-06-11; postal list covers older events.

const DC_POSTALS = `'60602','95141','22747','23917','82010','85036','50307'`;
const REAL_TRAFFIC = `(properties.traffic_class IS NULL
        AND (properties.$geoip_postal_code IS NULL
             OR properties.$geoip_postal_code NOT IN (${DC_POSTALS})))`;

// ── PostHog HogQL helper ──────────────────────────────────────────────────────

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

// ── GitHub Releases helper ────────────────────────────────────────────────────

async function fetchGithubReleases() {
  if (!RELEASES_REPO || !GITHUB_TOKEN) return null;
  const res = await fetch(`https://api.github.com/repos/${RELEASES_REPO}/releases?per_page=10`, {
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
  });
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

// ── Data fetching ─────────────────────────────────────────────────────────────

async function fetchMetrics() {
  console.log('Querying PostHog…');

  const [
    traffic, product, usage, platforms, surfaces, smartPaste, dau, wau, website, onboarding, releases,
  ] = await Promise.all([

    // Traffic: installs, launches, updates
    hogql(`
      SELECT
        event,
        countIf(toDate(timestamp) = today())      AS today,
        countIf(toDate(timestamp) = yesterday())  AS yesterday
      FROM events
      WHERE event IN ('app_installed','app_launched','app_updated')
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY event
    `),

    // Product: panel & history interactions
    hogql(`
      SELECT
        event,
        countIf(toDate(timestamp) = today())      AS today,
        countIf(toDate(timestamp) = yesterday())  AS yesterday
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

    // Usage: selections, errors
    hogql(`
      SELECT
        event,
        countIf(toDate(timestamp) = today())      AS today,
        countIf(toDate(timestamp) = yesterday())  AS yesterday
      FROM events
      WHERE event IN (
        'selection_captured','selection_capture_failed',
        'error_uncaught_js','error_tauri_invoke_failed','error_rust_panic'
      )
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY event
    `),

    // Platform split by launches today
    hogql(`
      SELECT
        properties.os_platform AS platform,
        countIf(toDate(timestamp) = today())      AS launches,
        countIf(toDate(timestamp) = yesterday())  AS launches_yesterday
      FROM events
      WHERE event = 'app_launched'
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY platform
      ORDER BY launches DESC
    `),

    // Surface split across all events today
    hogql(`
      SELECT
        properties.surface AS surface,
        countIf(toDate(timestamp) = today())      AS events,
        countIf(toDate(timestamp) = yesterday())  AS events_yesterday
      FROM events
      WHERE timestamp >= now() - INTERVAL 2 DAY
        AND properties.surface IS NOT NULL
        AND properties.surface != ''
        AND ${REAL_TRAFFIC}
      GROUP BY surface
      ORDER BY events DESC
    `),

    // Smart paste breakdown by kind (today only)
    hogql(`
      SELECT
        properties.kind AS kind,
        countIf(toDate(timestamp) = today()) AS uses
      FROM events
      WHERE event = 'smart_paste_used'
        AND timestamp >= now() - INTERVAL 1 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY kind
      ORDER BY uses DESC
      LIMIT 8
    `),

    // DAU: distinct users who launched the app
    hogql(`
      SELECT
        countIf(day = today())      AS dau_today,
        countIf(day = yesterday())  AS dau_yesterday
      FROM (
        SELECT DISTINCT distinct_id, toDate(timestamp) AS day
        FROM events
        WHERE event = 'app_launched'
          AND timestamp >= now() - INTERVAL 2 DAY
          AND ${REAL_TRAFFIC}
      )
    `),

    // WAU: distinct users who launched in the past 7 days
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

    // Website traffic: pageviews, downloads, demo, feedback
    hogql(`
      SELECT
        event,
        countIf(toDate(timestamp) = today())      AS today,
        countIf(toDate(timestamp) = yesterday())  AS yesterday
      FROM events
      WHERE event IN (
        '$pageview','download_clicked',
        'download_modal_opened','download_modal_submitted',
        'demo_interacted','demo_completed',
        'feedback_submitted'
      )
        AND timestamp >= now() - INTERVAL 2 DAY
        AND ${REAL_TRAFFIC}
      GROUP BY event
    `),

    // Onboarding & activation funnel (today vs yesterday)
    hogql(`
      SELECT
        event,
        countIf(toDate(timestamp) = today())      AS today,
        countIf(toDate(timestamp) = yesterday())  AS yesterday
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

    // GitHub Releases (optional)
    fetchGithubReleases(),
  ]);

  return { traffic, product, usage, platforms, surfaces, smartPaste, dau, wau, website, onboarding, releases };
}

// ── Formatting helpers ────────────────────────────────────────────────────────

function num(n) { return (n ?? 0).toLocaleString(); }

function pct(n, d) {
  if (!d) return '—';
  return ((n / d) * 100).toFixed(0) + '%';
}

function delta(today, yesterday) {
  const t = today ?? 0;
  const y = yesterday ?? 0;
  if (y === 0) return { pct: null, dir: 'neutral' };
  const p = ((t - y) / y) * 100;
  return { pct: Math.abs(p).toFixed(1), dir: p > 2 ? 'up' : p < -2 ? 'down' : 'neutral' };
}

function rowFromData(rows, eventName) {
  return rows.find(r => r.event === eventName) ?? { event: eventName, today: 0, yesterday: 0 };
}

function deltaColor(d, invert = false) {
  if (d.dir === 'up') return invert ? '#ef4444' : '#10b981';
  if (d.dir === 'down') return invert ? '#10b981' : '#ef4444';
  return '#6b7280';
}

function deltaArrow(d) {
  return d.dir === 'up' ? '↑' : d.dir === 'down' ? '↓' : '→';
}

// ── HTML components ───────────────────────────────────────────────────────────

function sectionHeader(title) {
  return `<div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;color:#6b7280;margin:32px 0 10px;">${title}</div>`;
}

function card(label, value, d, invert = false) {
  const color = deltaColor(d, invert);
  const arrow = deltaArrow(d);
  const deltaHtml = d.pct !== null
    ? `<div style="font-size:12px;color:${color};margin-top:4px;">${arrow} ${d.pct}% vs yesterday</div>`
    : `<div style="font-size:12px;color:#6b7280;margin-top:4px;">— new today</div>`;
  return `
    <td style="width:33%;padding:6px;">
      <div style="background:#111;border:1px solid #222;border-radius:10px;padding:16px;">
        <div style="font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px;">${label}</div>
        <div style="font-size:26px;font-weight:700;color:#f9fafb;letter-spacing:-1px;">${num(value)}</div>
        ${deltaHtml}
      </div>
    </td>`;
}

function tableRow(label, today, yesterday, invert = false) {
  const d = delta(today, yesterday);
  const color = deltaColor(d, invert);
  const arrow = deltaArrow(d);
  const badge = d.pct !== null
    ? `<span style="color:${color};font-size:11px;">${arrow} ${d.pct}%</span>`
    : `<span style="color:#374151;font-size:11px;">—</span>`;
  return `
    <tr>
      <td style="padding:10px 16px;font-size:13px;color:#d1d5db;border-bottom:1px solid #1c1c1c;">${label}</td>
      <td style="padding:10px 16px;font-size:13px;font-weight:600;color:#f9fafb;text-align:right;border-bottom:1px solid #1c1c1c;">${num(today)}</td>
      <td style="padding:10px 16px;font-size:12px;color:#6b7280;text-align:right;border-bottom:1px solid #1c1c1c;">${num(yesterday)}</td>
      <td style="padding:10px 16px;text-align:right;border-bottom:1px solid #1c1c1c;">${badge}</td>
    </tr>`;
}

function funnelRow(label, today, yesterday, rate, rateLabel = '') {
  const d = delta(today, yesterday);
  const color = deltaColor(d);
  const arrow = deltaArrow(d);
  const badge = d.pct !== null
    ? `<span style="color:${color};font-size:11px;">${arrow} ${d.pct}%</span>`
    : `<span style="color:#374151;font-size:11px;">—</span>`;
  return `
    <tr>
      <td style="padding:10px 16px;font-size:13px;color:#d1d5db;border-bottom:1px solid #1c1c1c;">${label}</td>
      <td style="padding:10px 16px;font-size:13px;font-weight:600;color:#f9fafb;text-align:right;border-bottom:1px solid #1c1c1c;">${num(today)}</td>
      <td style="padding:10px 16px;font-size:12px;color:#6b7280;text-align:right;border-bottom:1px solid #1c1c1c;">${num(yesterday)}</td>
      <td style="padding:10px 16px;text-align:right;border-bottom:1px solid #1c1c1c;">${badge}</td>
      <td style="padding:10px 16px;font-size:12px;font-weight:600;color:#a78bfa;text-align:right;border-bottom:1px solid #1c1c1c;">${rate}${rateLabel ? `<span style="font-size:10px;color:#6b7280;font-weight:400;margin-left:2px;">${rateLabel}</span>` : ''}</td>
    </tr>`;
}

function barSegments(items, total, colorMap, labelKey, valueKey) {
  return items.map(item => {
    const key = (item[labelKey] || '').toLowerCase();
    const val = item[valueKey] || 0;
    const p = (val / total) * 100;
    const color = colorMap[key] || '#374151';
    return `<div style="display:inline-block;width:${p.toFixed(1)}%;height:8px;background:${color};"></div>`;
  }).join('');
}

function legendItem(label, count, total, colorMap) {
  const key = label.toLowerCase();
  const color = colorMap[key] || '#374151';
  const p = ((count / total) * 100).toFixed(0);
  return `
    <td style="padding:4px 12px;text-align:center;">
      <div style="width:8px;height:8px;border-radius:50%;background:${color};display:inline-block;margin-right:4px;vertical-align:middle;"></div>
      <span style="font-size:12px;color:#9ca3af;vertical-align:middle;">${label}</span>
      <div style="font-size:14px;font-weight:600;color:#f9fafb;margin-top:2px;">${num(count)} <span style="font-size:11px;color:#6b7280;font-weight:400;">(${p}%)</span></div>
    </td>`;
}

// ── HTML email template ───────────────────────────────────────────────────────

function buildHtml(metrics) {
  const { traffic, product, usage, platforms, surfaces, smartPaste, dau, wau, website, onboarding, releases } = metrics;

  const date = new Date().toLocaleDateString('en-IN', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Asia/Kolkata',
  });

  const launches    = rowFromData(traffic, 'app_launched');
  const installs    = rowFromData(traffic, 'app_installed');
  const updates     = rowFromData(traffic, 'app_updated');
  const panelOpens  = rowFromData(product, 'panel_opened');
  const histClicks  = rowFromData(product, 'history_item_clicked');
  const searches    = rowFromData(product, 'history_searched');
  const pastes      = rowFromData(product, 'history_item_pasted_keyboard');
  const deletes     = rowFromData(product, 'history_item_deleted');
  const clears      = rowFromData(product, 'history_cleared');
  const smartTotal  = rowFromData(product, 'smart_paste_used');
  const selections  = rowFromData(usage, 'selection_captured');
  const capFails    = rowFromData(usage, 'selection_capture_failed');
  const jsErrors    = rowFromData(usage, 'error_uncaught_js');
  const tauriErrs   = rowFromData(usage, 'error_tauri_invoke_failed');
  const rustPanics  = rowFromData(usage, 'error_rust_panic');
  const pageviews   = rowFromData(website, '$pageview');
  const dlClicked   = rowFromData(website, 'download_clicked');
  const dlModalOpen = rowFromData(website, 'download_modal_opened');
  const dlModalSub  = rowFromData(website, 'download_modal_submitted');
  const demoInt     = rowFromData(website, 'demo_interacted');
  const demoComp    = rowFromData(website, 'demo_completed');
  const feedbackSub = rowFromData(website, 'feedback_submitted');
  const onbStart    = rowFromData(onboarding, 'onboarding_started');
  const onbDone     = rowFromData(onboarding, 'onboarding_completed');
  const actStart    = rowFromData(onboarding, 'activation_started');
  const actDone     = rowFromData(onboarding, 'activation_completed');
  const permGranted = rowFromData(onboarding, 'permission_granted');
  const permDenied  = rowFromData(onboarding, 'permission_denied_or_skipped');

  const dauToday   = dau[0]?.dau_today ?? 0;
  const dauYest    = dau[0]?.dau_yesterday ?? 0;
  const wauVal     = wau[0]?.wau ?? 0;
  const dauDelta   = delta(dauToday, dauYest);
  const stickiness = wauVal > 0 ? ((dauToday / wauVal) * 100).toFixed(0) : null;

  const totalErrors     = (jsErrors.today ?? 0) + (tauriErrs.today ?? 0) + (rustPanics.today ?? 0);
  const totalErrorsYest = (jsErrors.yesterday ?? 0) + (tauriErrs.yesterday ?? 0) + (rustPanics.yesterday ?? 0);
  const errDelta        = delta(totalErrors, totalErrorsYest);

  const platformTotal = platforms.reduce((s, r) => s + (r.launches ?? 0), 0) || 1;
  const surfaceTotal  = surfaces.reduce((s, r) => s + (r.events ?? 0), 0) || 1;
  const smartTotal_n  = smartPaste.reduce((s, r) => s + (r.uses ?? 0), 0) || 1;

  const dlConvRate    = pct(dlModalSub.today, dlModalOpen.today);
  const onbCompRate   = pct(onbDone.today, onbStart.today);
  const actCompRate   = pct(actDone.today, actStart.today);
  const permGrantRate = pct(permGranted.today, permGranted.today + permDenied.today);

  const captureSuccessRate = (selections.today + capFails.today) > 0
    ? ((selections.today / (selections.today + capFails.today)) * 100).toFixed(1)
    : null;

  const COLORS      = { macos: '#6ee7b7', windows: '#60a5fa', linux: '#f59e0b', unknown: '#6b7280' };
  const SURF_COLORS = { app: '#6ee7b7', ext: '#a78bfa', web: '#fb923c', unknown: '#6b7280' };

  const platformBar    = barSegments(platforms, platformTotal, COLORS, 'platform', 'launches');
  const surfaceBar     = barSegments(surfaces, surfaceTotal, SURF_COLORS, 'surface', 'events');
  const platformLegend = platforms.map(p => legendItem(p.platform || 'unknown', p.launches ?? 0, platformTotal, COLORS)).join('');
  const surfaceLegend  = surfaces.map(s => legendItem(s.surface || 'unknown', s.events ?? 0, surfaceTotal, SURF_COLORS)).join('');

  const smartPasteRows = smartPaste.length > 0
    ? smartPaste.map(r => `
        <tr>
          <td style="padding:8px 16px;font-size:13px;color:#d1d5db;border-bottom:1px solid #1c1c1c;">${r.kind || 'unknown'}</td>
          <td style="padding:8px 16px;font-size:13px;font-weight:600;color:#f9fafb;text-align:right;border-bottom:1px solid #1c1c1c;">${num(r.uses)}</td>
          <td style="padding:8px 16px;text-align:right;border-bottom:1px solid #1c1c1c;font-size:12px;color:#6b7280;">${((r.uses / smartTotal_n) * 100).toFixed(0)}%</td>
        </tr>`).join('')
    : `<tr><td colspan="3" style="padding:16px;text-align:center;color:#374151;font-size:13px;">No smart paste usage today</td></tr>`;

  const releasesSection = releases && releases.length > 0 ? `
  ${sectionHeader('📥 Release Downloads (All-Time)')}
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#111;border:1px solid #222;border-radius:10px;border-collapse:collapse;overflow:hidden;">
    <thead>
      <tr style="border-bottom:1px solid #222;">
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Release</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Downloads</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Published</th>
      </tr>
    </thead>
    <tbody>
      ${releases.slice(0, 8).map(r => {
        const pub = new Date(r.publishedAt).toLocaleDateString('en-IN', { month: 'short', day: 'numeric', year: 'numeric' });
        return `
        <tr>
          <td style="padding:10px 16px;font-size:13px;color:#d1d5db;border-bottom:1px solid #1c1c1c;">
            ${r.name}${r.prerelease ? ' <span style="font-size:10px;color:#f59e0b;background:#1c1a0d;border-radius:4px;padding:1px 5px;">pre</span>' : ''}
          </td>
          <td style="padding:10px 16px;font-size:13px;font-weight:600;color:#f9fafb;text-align:right;border-bottom:1px solid #1c1c1c;">${num(r.totalDownloads)}</td>
          <td style="padding:10px 16px;font-size:12px;color:#6b7280;text-align:right;border-bottom:1px solid #1c1c1c;">${pub}</td>
        </tr>`;
      }).join('')}
    </tbody>
  </table>
  <div style="background:#111;border:1px solid #222;border-top:none;border-radius:0 0 10px 10px;padding:12px 16px;">
    <span style="font-size:12px;color:#9ca3af;">Total all-time downloads: </span>
    <span style="font-size:13px;font-weight:700;color:#6ee7b7;">${num(releases.reduce((s, r) => s + r.totalDownloads, 0))}</span>
  </div>` : '';

  const dauDColor = deltaColor(dauDelta);
  const dauDArrow = deltaArrow(dauDelta);
  const launchD   = delta(launches.today, launches.yesterday);
  const pulseItems = [
    { label: 'DAU',        value: num(dauToday),        sub: dauDelta.pct ? `${dauDArrow} ${dauDelta.pct}%` : '—',              subColor: dauDColor },
    { label: 'WAU',        value: num(wauVal),           sub: 'rolling 7d',                                                       subColor: '#6b7280' },
    { label: 'Stickiness', value: stickiness ? stickiness + '%' : '—', sub: 'DAU/WAU',                                           subColor: '#6b7280' },
    { label: 'Launches',   value: num(launches.today),   sub: launchD.pct ? `${deltaArrow(launchD)} ${launchD.pct}%` : '—',      subColor: deltaColor(launchD) },
    { label: 'Installs',   value: num(installs.today),   sub: 'today',                                                            subColor: '#6b7280' },
    { label: 'Errors',     value: num(totalErrors),      sub: errDelta.pct ? `${deltaArrow(errDelta)} ${errDelta.pct}%` : '—',   subColor: deltaColor(errDelta, true) },
  ];

  const pulseRow = pulseItems.map(p => `
    <td style="padding:0 4px;text-align:center;">
      <div style="background:#111;border:1px solid #222;border-radius:8px;padding:12px 8px;">
        <div style="font-size:10px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:4px;">${p.label}</div>
        <div style="font-size:18px;font-weight:700;color:#f9fafb;letter-spacing:-0.5px;">${p.value}</div>
        <div style="font-size:10px;color:${p.subColor};margin-top:2px;">${p.sub}</div>
      </div>
    </td>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pluks Daily Analytics – ${date}</title>
</head>
<body style="margin:0;padding:0;background:#0a0a0a;color:#e5e7eb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased;">
<div style="max-width:680px;margin:0 auto;padding:24px 16px;">

  <!-- Header -->
  <div style="text-align:center;padding:32px 0 8px;">
    <div style="font-size:22px;font-weight:700;color:#fff;letter-spacing:-0.5px;">
      plu<span style="color:#6ee7b7;">ks</span> <span style="color:#374151;font-weight:400;">·</span> daily analytics
    </div>
    <div style="font-size:13px;color:#4b5563;margin-top:6px;">${date} &nbsp;·&nbsp; Asia/Kolkata</div>
  </div>

  <!-- Pulse: compact at-a-glance row -->
  <table width="100%" cellpadding="0" cellspacing="4" style="margin:20px 0 4px;">
    <tr>${pulseRow}</tr>
  </table>

  <!-- Hero: DAU + WAU + Stickiness -->
  <div style="display:flex;gap:0;margin:20px 0;">
    <div style="flex:2;background:linear-gradient(135deg,#0d1f17 0%,#111 100%);border:1px solid #1c2e22;border-radius:12px 0 0 12px;padding:24px;text-align:center;">
      <div style="font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:8px;">Daily Active Users</div>
      <div style="font-size:48px;font-weight:800;color:#6ee7b7;letter-spacing:-2px;">${num(dauToday)}</div>
      ${dauDelta.pct !== null
        ? `<div style="font-size:13px;color:${deltaColor(dauDelta)};margin-top:4px;">
             ${deltaArrow(dauDelta)} ${dauDelta.pct}% vs yesterday (${num(dauYest)})
           </div>`
        : `<div style="font-size:13px;color:#6b7280;margin-top:4px;">first day of data</div>`}
    </div>
    <div style="flex:1;background:#111;border:1px solid #222;border-left:none;border-right:none;padding:20px 12px;text-align:center;">
      <div style="font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:8px;">7-Day Active</div>
      <div style="font-size:32px;font-weight:800;color:#a78bfa;letter-spacing:-1px;">${num(wauVal)}</div>
      <div style="font-size:12px;color:#6b7280;margin-top:4px;">rolling window</div>
    </div>
    <div style="flex:1;background:#111;border:1px solid #222;border-radius:0 12px 12px 0;padding:20px 12px;text-align:center;">
      <div style="font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:1.5px;margin-bottom:8px;">Stickiness</div>
      <div style="font-size:32px;font-weight:800;color:${stickiness && parseInt(stickiness) >= 20 ? '#6ee7b7' : '#f59e0b'};letter-spacing:-1px;">${stickiness ? stickiness + '%' : '—'}</div>
      <div style="font-size:12px;color:#6b7280;margin-top:4px;">DAU / WAU</div>
    </div>
  </div>

  <!-- Traffic -->
  ${sectionHeader('🚦 Traffic')}
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr>
      ${card('Launches', launches.today, delta(launches.today, launches.yesterday))}
      ${card('Installs', installs.today, delta(installs.today, installs.yesterday))}
      ${card('Updates', updates.today, delta(updates.today, updates.yesterday))}
    </tr>
  </table>

  <!-- Platform Breakdown -->
  ${sectionHeader('🖥️ Platform Breakdown')}
  <div style="background:#111;border:1px solid #222;border-radius:10px;padding:16px;">
    <div style="height:8px;border-radius:4px;overflow:hidden;background:#1c1c1c;margin-bottom:16px;">
      ${platformBar}
    </div>
    <table width="100%" cellpadding="0" cellspacing="0"><tr>${platformLegend}</tr></table>
  </div>

  <!-- Surface Breakdown -->
  ${sectionHeader('🌐 Surface Breakdown')}
  <div style="background:#111;border:1px solid #222;border-radius:10px;padding:16px;">
    <div style="height:8px;border-radius:4px;overflow:hidden;background:#1c1c1c;margin-bottom:16px;">
      ${surfaceBar}
    </div>
    <table width="100%" cellpadding="0" cellspacing="0"><tr>${surfaceLegend}</tr></table>
  </div>

  <!-- Website & Marketing -->
  ${sectionHeader('🌍 Website & Marketing')}
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#111;border:1px solid #222;border-radius:10px;border-collapse:collapse;overflow:hidden;">
    <thead>
      <tr style="border-bottom:1px solid #222;">
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Event</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Today</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Yesterday</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Δ</th>
      </tr>
    </thead>
    <tbody>
      ${tableRow('Page views', pageviews.today, pageviews.yesterday)}
      ${tableRow('Download button clicked', dlClicked.today, dlClicked.yesterday)}
      ${tableRow('Download modal opened', dlModalOpen.today, dlModalOpen.yesterday)}
      ${tableRow('Download submitted (lead)', dlModalSub.today, dlModalSub.yesterday)}
      ${tableRow('Demo interacted', demoInt.today, demoInt.yesterday)}
      ${tableRow('Demo completed', demoComp.today, demoComp.yesterday)}
      ${tableRow('Feedback submitted', feedbackSub.today, feedbackSub.yesterday)}
    </tbody>
  </table>
  ${dlModalOpen.today > 0 ? `
  <div style="background:#111;border:1px solid #222;border-top:none;border-radius:0 0 10px 10px;padding:12px 16px;">
    <span style="font-size:12px;color:#9ca3af;">Download modal → submission conversion: </span>
    <span style="font-size:13px;font-weight:700;color:#6ee7b7;">${dlConvRate}</span>
  </div>` : ''}

  <!-- Release Downloads (optional) -->
  ${releasesSection}

  <!-- Product -->
  ${sectionHeader('📦 Product')}
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#111;border:1px solid #222;border-radius:10px;border-collapse:collapse;overflow:hidden;">
    <thead>
      <tr style="border-bottom:1px solid #222;">
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Event</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Today</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Yesterday</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Δ</th>
      </tr>
    </thead>
    <tbody>
      ${tableRow('Panel opened', panelOpens.today, panelOpens.yesterday)}
      ${tableRow('History item clicked', histClicks.today, histClicks.yesterday)}
      ${tableRow('Pasted via keyboard', pastes.today, pastes.yesterday)}
      ${tableRow('Smart pastes', smartTotal.today, smartTotal.yesterday)}
      ${tableRow('Searches performed', searches.today, searches.yesterday)}
      ${tableRow('Items deleted', deletes.today, deletes.yesterday)}
      ${tableRow('History cleared', clears.today, clears.yesterday, true)}
    </tbody>
  </table>

  ${smartPaste.length > 0 ? `
  <div style="margin-top:12px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#111;border:1px solid #222;border-radius:10px;border-collapse:collapse;overflow:hidden;">
      <thead>
        <tr style="border-bottom:1px solid #222;">
          <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Smart Paste Kind</th>
          <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Uses Today</th>
          <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Share</th>
        </tr>
      </thead>
      <tbody>${smartPasteRows}</tbody>
    </table>
  </div>` : ''}

  <!-- Usage -->
  ${sectionHeader('⚡ Usage')}
  <table width="100%" cellpadding="0" cellspacing="0">
    <tr>
      ${card('Selections captured', selections.today, delta(selections.today, selections.yesterday))}
      ${card('Smart pastes', smartTotal.today, delta(smartTotal.today, smartTotal.yesterday))}
      ${card('Errors', totalErrors, errDelta, true)}
    </tr>
  </table>

  ${captureSuccessRate !== null ? `
  <div style="background:#111;border:1px solid #222;border-radius:10px;padding:14px 16px;margin-top:12px;">
    <span style="font-size:13px;color:#9ca3af;">Capture success rate:&nbsp;</span>
    <span style="font-size:14px;font-weight:700;color:${parseFloat(captureSuccessRate) >= 95 ? '#10b981' : '#f59e0b'};">
      ${captureSuccessRate}%
    </span>
    <span style="font-size:12px;color:#4b5563;margin-left:8px;">(${num(capFails.today)} failed today)</span>
  </div>` : ''}

  ${totalErrors > 0 ? `
  <div style="background:#111;border:1px solid #222;border-radius:10px;padding:14px 16px;margin-top:12px;">
    <div style="font-size:12px;color:#6b7280;margin-bottom:8px;">Error breakdown today</div>
    <table width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td style="font-size:13px;color:#d1d5db;padding:4px 0;">JS errors</td>
        <td style="font-size:13px;font-weight:600;color:#f9fafb;text-align:right;padding:4px 0;">${num(jsErrors.today)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#d1d5db;padding:4px 0;">Tauri invoke errors</td>
        <td style="font-size:13px;font-weight:600;color:#f9fafb;text-align:right;padding:4px 0;">${num(tauriErrs.today)}</td>
      </tr>
      <tr>
        <td style="font-size:13px;color:#d1d5db;padding:4px 0;">Rust panics</td>
        <td style="font-size:13px;font-weight:600;color:${rustPanics.today > 0 ? '#ef4444' : '#f9fafb'};text-align:right;padding:4px 0;">${num(rustPanics.today)}</td>
      </tr>
    </table>
  </div>` : ''}

  <!-- Onboarding & Activation Funnel -->
  ${sectionHeader('🎯 Onboarding & Activation')}
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#111;border:1px solid #222;border-radius:10px;border-collapse:collapse;overflow:hidden;">
    <thead>
      <tr style="border-bottom:1px solid #222;">
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:left;text-transform:uppercase;letter-spacing:1px;">Step</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Today</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Yesterday</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Δ</th>
        <th style="padding:10px 16px;font-size:11px;color:#6b7280;font-weight:600;text-align:right;text-transform:uppercase;letter-spacing:1px;">Conv.</th>
      </tr>
    </thead>
    <tbody>
      ${funnelRow('Onboarding started', onbStart.today, onbStart.yesterday, onbCompRate, 'completion')}
      ${funnelRow('Onboarding completed', onbDone.today, onbDone.yesterday, onbCompRate)}
      ${funnelRow('Activation started', actStart.today, actStart.yesterday, actCompRate, 'completion')}
      ${funnelRow('Activation completed', actDone.today, actDone.yesterday, actCompRate)}
      ${funnelRow('Permission granted', permGranted.today, permGranted.yesterday, permGrantRate, 'grant rate')}
    </tbody>
  </table>

  <!-- Footer -->
  <div style="text-align:center;padding:32px 0 16px;border-top:1px solid #111;margin-top:32px;">
    <div style="font-size:12px;color:#374151;">
      Pluks Analytics Digest &nbsp;·&nbsp; Powered by PostHog${releases ? ' + GitHub Releases' : ''}<br>
      Datacenter/bot traffic excluded &nbsp;·&nbsp; All times in UTC<br>
      <a href="https://us.posthog.com" style="color:#6b7280;text-decoration:none;">Open PostHog →</a>
    </div>
  </div>

</div>
</body>
</html>`;
}

// ── Email sending ─────────────────────────────────────────────────────────────

async function sendEmail(html) {
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: GMAIL_USER, pass: GMAIL_PASS },
  });

  const date = new Date().toLocaleDateString('en-IN', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'Asia/Kolkata',
  });

  await transporter.sendMail({
    from: `Pluks Analytics <${GMAIL_USER}>`,
    to: RECIPIENT,
    subject: `Pluks Daily Analytics – ${date}`,
    html,
    text: 'Please view this email in an HTML-capable client.',
  });

  console.log(`Email sent to ${RECIPIENT}`);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const metrics = await fetchMetrics();
  const html = buildHtml(metrics);

  if (DRY_RUN) {
    writeFileSync('digest-preview.html', html);
    console.log('Wrote digest-preview.html — open it in a browser to preview the email');
    return;
  }

  await sendEmail(html);
}

main().catch(err => { console.error(err); process.exit(1); });
