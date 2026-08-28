# Pluks Analytics Email Pipeline

Two scripts that power the daily analytics email sent to `parth.dixit@alumni.iitd.ac.in`.

## How it works

```
PostHog API  →  posthog_fetch.py  →  JSON  →  build_email.py  →  HTML email
```

The Claude Code scheduled task runs daily, calls these scripts, and sends the
result via the Gmail MCP.

## Required environment variables

Set these in your **Claude Code on the Web** session environment:

| Variable | Description |
|---|---|
| `POSTHOG_API_KEY` | Personal API key from PostHog → Settings → Personal API Keys (needs Project read access) |
| `POSTHOG_PROJECT_ID` | Numeric project ID from PostHog → Project Settings → General |

Optional:

| Variable | Default | Description |
|---|---|---|
| `POSTHOG_HOST` | `https://us.posthog.com` | Self-hosted PostHog URL |
| `ANALYTICS_DATE` | Yesterday (Asia/Kolkata) | Override report date (YYYY-MM-DD) |

## Usage

```bash
# Fetch and build in one pipeline
python analytics/posthog_fetch.py | python analytics/build_email.py > report.html

# With a specific date
ANALYTICS_DATE=2026-07-20 python analytics/posthog_fetch.py | python analytics/build_email.py
```

## Event names expected in PostHog

| Email metric | PostHog event |
|---|---|
| App launches | `app_launched` or `$pageview` |
| Installs | `$install` |
| Updates | `$autoupdate` |
| Panel opened | `panel_opened` |
| History item clicked | `history_item_clicked` |
| Pasted via keyboard | `pasted_via_keyboard` |
| Searches performed | `search_performed` |
| Items deleted | `item_deleted` |
| History cleared | `history_cleared` |
| Selections captured | `selection_captured` |
| Selection failures | `selection_capture_failed` |
| Smart pastes | `smart_paste` |
| Errors | `error` |

Platform comes from `properties.$os`, surface from `properties.surface`.
