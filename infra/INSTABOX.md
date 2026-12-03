# Testing on InstaBox

InstaBox's rules forbid bulk unsolicited email and scanning other people's systems, so a Frithly
test machine there runs in **safe mode**:

- `SENDING_DISABLED=1`: the worker scans, scores and writes drafts, but never sends anything.
- `EMAIL_FINDER=off`: no email finding, so no connections to other companies' mail servers.
- Gentle scanning (`SCAN_CONCURRENCY=2`, 1.5 s between requests to a site), robots.txt respected.

Everything else works: sign-up, onboarding, the signal engine on real companies, opportunities,
AI drafts (with `ANTHROPIC_API_KEY`), the inbox view and analytics.

## Idle pauses

InstaBox pauses a machine after 30 minutes without activity. Nothing is lost: the database is on
disk, and queued work catches up when the machine wakes. A cron watchdog (`infra/box-start.sh`,
every 2 minutes and at boot) restarts Postgres, the web app and the worker if a pause or reboot
stopped them. The setup does not try to keep the machine awake; if you need it always on, use
InstaBox's own setting for that.

## Set up

On the InstaBox terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/akashsaam007-ctrl/frithly/main/infra/instabox-setup.sh | bash
```

It installs Node 22, pnpm and Postgres, clones the repo, writes `~/frithly/.env` in safe mode,
runs the migrations, builds the web app and starts the web app (port 3000) and the worker.
Run the same command again to update to the latest code.

- Sign in: there is no email server, so the 6-digit code is printed to the web log:
  `grep -i code ~/frithly/logs/web.log | tail -3`
- AI drafts and triage: add `ANTHROPIC_API_KEY=...` to `~/frithly/.env` and run the command again.
- Logs: `tail -f ~/frithly/logs/worker.log`
- Scan one workspace now: `cd ~/frithly/apps/worker && env $(grep -v '^#' ../../.env | grep = | xargs -d '\n') pnpm scan-now <workspace-id>`

Do not set `SENDING_DISABLED=0` or `EMAIL_FINDER=smtp` on this machine. Real sending belongs on the
production worker (Google Cloud, then your own server).
