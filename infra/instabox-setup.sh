#!/usr/bin/env bash
# Frithly test machine (InstaBox or any fresh Ubuntu/Debian box): web app + worker + local Postgres.
# Safe mode: SENDING_DISABLED=1 and EMAIL_FINDER=off, so nothing is emailed and no mail servers are contacted.
#   curl -fsSL https://raw.githubusercontent.com/akashsaam007-ctrl/frithly/main/infra/instabox-setup.sh | bash
# Run it again any time to pull the latest code and restart.
set -euo pipefail
# Everything below is one block, so bash reads the whole script before running any of it.
{
APP="$HOME/frithly"
SUDO=$([ "$(id -u)" = 0 ] && echo "" || echo sudo)
PGSU=$([ "$(id -u)" = 0 ] && echo "runuser -u postgres --" || echo "sudo -u postgres")

echo "1/6 System packages"
# Never let apt ask questions: this script is piped into bash, so a prompt would read the script itself.
APT="$SUDO env DEBIAN_FRONTEND=noninteractive apt-get -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold"
$APT update </dev/null
$APT install curl ca-certificates gnupg openssl </dev/null
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO env DEBIAN_FRONTEND=noninteractive bash -
  $APT install nodejs </dev/null
fi
command -v psql >/dev/null || $APT install postgresql postgresql-contrib </dev/null
command -v git >/dev/null || $APT install git </dev/null
command -v pnpm >/dev/null || $SUDO npm i -g pnpm@10.12.1

echo "2/6 Postgres"
$SUDO service postgresql start >/dev/null 2>&1 || $SUDO systemctl start postgresql || true
$PGSU psql -tc "SELECT 1 FROM pg_roles WHERE rolname='frithly'" | grep -q 1 || \
  $PGSU psql -c "CREATE ROLE frithly LOGIN PASSWORD 'frithly'"
$PGSU psql -tc "SELECT 1 FROM pg_database WHERE datname='frithly'" | grep -q 1 || \
  $PGSU psql -c "CREATE DATABASE frithly OWNER frithly"

echo "3/6 Code"
[ -d "$APP" ] || git clone https://github.com/akashsaam007-ctrl/frithly "$APP"
cd "$APP"
git pull --ff-only

echo "4/6 Settings"
if [ ! -f .env ]; then
  cp .env.example .env
  set_env() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
  set_env DATABASE_URL "postgres://frithly:frithly@localhost:5432/frithly"
  set_env ENCRYPTION_KEY "$(openssl rand -base64 32)"
  set_env APP_URL "http://localhost:3000"
  set_env TEASER_MODE 0
  set_env SENDING_DISABLED 1
  set_env EMAIL_FINDER off
  set_env ALLOW_LOG_MAIL 1        # sign-in codes are printed to logs/web.log instead of emailed
  set_env SCAN_CONCURRENCY 2      # gentle on the sites we read
  set_env SCANNER_MIN_GAP_MS 1500
  echo "   Created .env in safe test mode. Add ANTHROPIC_API_KEY to it for AI drafts and triage (optional)."
fi
# Read .env line by line (values can hold < > and spaces, which `source` would choke on).
while IFS= read -r l || [ -n "$l" ]; do case "$l" in [A-Za-z_]*=*) export "$l";; esac; done < .env
if [ "${SENDING_DISABLED:-0}" != 1 ]; then echo "   Warning: SENDING_DISABLED is not 1 in .env; this machine could send email."; fi

echo "5/6 Install, migrate, build"
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm --filter @frithly/web build

echo "6/6 Start, and restart after any pause or reboot"
mkdir -p logs
cat > "$APP/infra/box-start.sh" <<'SH'
#!/usr/bin/env bash
# Starts Postgres, the web app and the worker if any of them is not running. Safe to run any time.
# Usage: box-start.sh            start what is missing
#        box-start.sh restart    stop both apps first (after an update)
APP="$HOME/frithly"; cd "$APP" || exit 0
SUDO=$([ "$(id -u)" = 0 ] && echo "" || echo sudo)
mkdir -p logs
# Processes are found by the folder they run in, never by matching command text.
pids_in() { for p in $(pgrep -u "$(id -u)" 2>/dev/null); do [ "$(readlink "/proc/$p/cwd" 2>/dev/null)" = "$1" ] && echo "$p"; done; }
running() { [ -n "$(pids_in "$APP/apps/$1")" ]; }
stop() { for p in $(pids_in "$APP/apps/$1"); do [ "$p" != "$$" ] && kill "$p" 2>/dev/null; done; }
if [ "${1:-}" = restart ]; then stop web; stop worker; sleep 2; fi
pg_isready -q -h localhost || { $SUDO service postgresql start >/dev/null 2>&1 || $SUDO systemctl start postgresql >/dev/null 2>&1; sleep 3; }
while IFS= read -r l || [ -n "$l" ]; do case "$l" in [A-Za-z_]*=*) export "$l";; esac; done < .env
running web    || (cd apps/web && setsid nohup pnpm start -p 3000 >> "$APP/logs/web.log" 2>&1 </dev/null &)
running worker || (cd apps/worker && setsid nohup pnpm start >> "$APP/logs/worker.log" 2>&1 </dev/null &)
exit 0
SH
chmod +x "$APP/infra/box-start.sh"
"$APP/infra/box-start.sh" restart
# Watchdog: after a pause or reboot, cron brings everything back within 2 minutes.
command -v crontab >/dev/null || { $APT install cron </dev/null >/dev/null; }
$SUDO service cron start >/dev/null 2>&1 || true
( crontab -l 2>/dev/null | grep -v box-start.sh; echo "@reboot $APP/infra/box-start.sh"; echo "*/2 * * * * $APP/infra/box-start.sh" ) | crontab -
sleep 8
curl -fs -o /dev/null http://localhost:3000 && echo "   Web app: http://localhost:3000" || echo "   Web app is starting; see logs/web.log"
echo "   Worker log: tail -f $APP/logs/worker.log"
echo "   Sign-in codes: grep -i code $APP/logs/web.log | tail -3"
echo "   After a pause everything restarts by itself (cron runs infra/box-start.sh every 2 minutes)."
}
exit 0
