#!/usr/bin/env node
/**
 * Pluks Daily Analytics Email
 *
 * Pulls metrics from configured sources, generates an HTML dashboard,
 * and sends it via Gmail API. Run with: node scripts/analytics-email.js
 *
 * Required env vars (set in GitHub Actions secrets or .env):
 *   GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN
 *   RECIPIENT_EMAIL   — who to send to (e.g. parth.dixit@alumni.iitd.ac.in)
 *
 * Optional analytics sources (configure as many as you use):
 *   PLAUSIBLE_SITE_ID, PLAUSIBLE_API_KEY  — Plausible Analytics
 *   GA4_PROPERTY_ID, GA4_SERVICE_ACCOUNT  — Google Analytics 4 (JSON key)
 *   GITHUB_TOKEN, GITHUB_REPO             — GitHub release download counts
 */

const https = require("https");

// ─── Config ────────────────────────────────────────────────────────────────

const CONFIG = {
  recipient: process.env.RECIPIENT_EMAIL || "parth.dixit@alumni.iitd.ac.in",
  sender: process.env.SENDER_EMAIL || "parthdixit.iitd@gmail.com",
  plausible: {
    siteId: process.env.PLAUSIBLE_SITE_ID || "pluks.app",
    apiKey: process.env.PLAUSIBLE_API_KEY,
  },
  github: {
    token: process.env.GITHUB_TOKEN,
    repo: process.env.GITHUB_REPO || "darth-pixit/pluks",
  },
  gmail: {
    clientId: process.env.GMAIL_CLIENT_ID,
    clientSecret: process.env.GMAIL_CLIENT_SECRET,
    refreshToken: process.env.GMAIL_REFRESH_TOKEN,
  },
};

// ─── Data Fetching ──────────────────────────────────────────────────────────

async function fetchPlausibleStats() {
  if (!CONFIG.plausible.apiKey) return null;

  const yesterday = new Date(Date.now() - 86400000);
  const date = yesterday.toISOString().slice(0, 10);

  const endpoints = [
    `/api/v1/stats/aggregate?site_id=${CONFIG.plausible.siteId}&period=day&date=${date}&metrics=visitors,pageviews,bounce_rate,visit_duration`,
    `/api/v1/stats/breakdown?site_id=${CONFIG.plausible.siteId}&period=day&date=${date}&property=visit:source&limit=5`,
  ];

  try {
    const [agg, sources] = await Promise.all(
      endpoints.map((path) =>
        apiGet("plausible.io", path, {
          Authorization: `Bearer ${CONFIG.plausible.apiKey}`,
        })
      )
    );
    return { aggregate: agg.results, sources: sources.results };
  } catch (e) {
    console.warn("Plausible fetch failed:", e.message);
    return null;
  }
}

async function fetchGitHubDownloads() {
  if (!CONFIG.github.token) return null;

  try {
    const releases = await apiGet(
      "api.github.com",
      `/repos/${CONFIG.github.repo}/releases?per_page=5`,
      {
        Authorization: `Bearer ${CONFIG.github.token}`,
        "User-Agent": "pluck-analytics/1.0",
      }
    );

    const today = new Date().toISOString().slice(0, 10);
    const counts = { macos: 0, windows: 0 };

    for (const release of releases) {
      for (const asset of release.assets || []) {
        // Match .dmg for macOS, .exe / .msi for Windows
        if (/\.(dmg)$/i.test(asset.name)) counts.macos += asset.download_count;
        if (/\.(exe|msi)$/i.test(asset.name)) counts.windows += asset.download_count;
      }
    }

    return counts;
  } catch (e) {
    console.warn("GitHub fetch failed:", e.message);
    return null;
  }
}

// ─── Gmail OAuth ────────────────────────────────────────────────────────────

async function getAccessToken() {
  const body = new URLSearchParams({
    client_id: CONFIG.gmail.clientId,
    client_secret: CONFIG.gmail.clientSecret,
    refresh_token: CONFIG.gmail.refreshToken,
    grant_type: "refresh_token",
  }).toString();

  const data = await apiPost(
    "oauth2.googleapis.com",
    "/token",
    body,
    { "Content-Type": "application/x-www-form-urlencoded" }
  );
  return data.access_token;
}

async function sendEmail(accessToken, subject, htmlBody) {
  const message = [
    `To: ${CONFIG.recipient}`,
    `From: ${CONFIG.sender}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    'Content-Type: text/html; charset="UTF-8"',
    "",
    htmlBody,
  ].join("\r\n");

  const encoded = Buffer.from(message).toString("base64url");

  await apiPost(
    "gmail.googleapis.com",
    "/gmail/v1/users/me/messages/send",
    JSON.stringify({ raw: encoded }),
    {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    }
  );
}

// ─── HTML Generation ────────────────────────────────────────────────────────

function buildHtml(data) {
  const { date, traffic, downloads, updateVersions, sources, trend } = data;
  return generateEmailHtml({ date, traffic, downloads, updateVersions, sources, trend });
}

// Imported from analytics-email-template.js (see scripts/email-template.js)
function generateEmailHtml(data) {
  // See scripts/email-template.js for the full HTML template.
  // This is separated for testability.
  const { renderEmailHtml } = require("./email-template");
  return renderEmailHtml(data);
}

// ─── HTTP helpers ────────────────────────────────────────────────────────────

function apiGet(host, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host, path, method: "GET", headers },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => {
          try { resolve(JSON.parse(body)); }
          catch (e) { reject(new Error(`Parse error: ${body.slice(0, 200)}`)); }
        });
      }
    );
    req.on("error", reject);
    req.end();
  });
}

function apiPost(host, path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host, path, method: "POST",
        headers: { "Content-Length": Buffer.byteLength(body), ...headers },
      },
      (res) => {
        let data = "";
        res.on("data", (d) => (data += d));
        res.on("end", () => {
          try { resolve(JSON.parse(data)); }
          catch (e) { reject(new Error(`Parse error: ${data.slice(0, 200)}`)); }
        });
      }
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

// ─── Main ───────────────────────────────────────────────────────────────────

async function main() {
  console.log("Fetching Pluks analytics...");

  const [plausible, github] = await Promise.all([
    fetchPlausibleStats(),
    fetchGitHubDownloads(),
  ]);

  // Merge live data with fallback sample data (labelled clearly in the email)
  const hasRealData = !!(plausible || github);

  const traffic = plausible?.aggregate
    ? {
        visitors: plausible.aggregate.visitors.value,
        pageviews: plausible.aggregate.pageviews.value,
        bounceRate: plausible.aggregate.bounce_rate.value,
        visitDuration: plausible.aggregate.visit_duration.value,
      }
    : null;

  const sources = plausible?.sources?.map((s) => ({
    name: s.source || "Direct",
    visitors: s.visitors,
  })) ?? null;

  const now = new Date();
  const dateStr = now.toLocaleDateString("en-GB", {
    weekday: "short", day: "numeric", month: "short", year: "numeric",
  });

  const { renderEmailHtml } = require("./email-template");
  const html = renderEmailHtml({
    date: dateStr,
    hasRealData,
    traffic,
    downloads: github,
    sources,
  });

  const subject = `Pluks Analytics · ${dateStr}`;

  if (CONFIG.gmail.clientId && CONFIG.gmail.refreshToken) {
    console.log("Sending email via Gmail API...");
    const token = await getAccessToken();
    await sendEmail(token, subject, html);
    console.log(`Sent to ${CONFIG.recipient}`);
  } else {
    console.log("Gmail credentials not configured — writing to output.html");
    require("fs").writeFileSync("output.html", html);
    console.log("Preview at: output.html");
  }
}

main().catch((err) => {
  console.error("Analytics failed:", err);
  process.exit(1);
});
