#!/usr/bin/env bash
# Frithly test machine (InstaBox or any fresh Ubuntu/Debian box): web app + worker + local Postgres.
# Safe mode: SENDING_DISABLED=1 and EMAIL_FINDER=off, so nothing is emailed and no mail servers are contacted.
#   curl -fsSL https://raw.githubusercontent.com/akashsaam007-ctrl/frithly/main/infra/instabox-setup.sh | bash
# Run it again any time to pull the latest code and restart.
set -euo pipefail
APP="$HOME/frithly"
SUDO=$([ "$(id -u)" = 0 ] && echo "" || echo sudo)

echo "1/6 System packages"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO bash -
  $SUDO apt-get install -y nodejs
fi
command -v psql >/dev/null || $SUDO apt-get install -y postgresql postgresql-contrib
command -v git >/dev/null || $SUDO apt-get install -y git
command -v pnpm >/dev/null || $SUDO npm i -g pnpm@9

echo "2/6 Postgres"
$SUDO service postgresql start >/dev/null 2>&1 || $SUDO systemctl start postgresql || true
$SUDO -u postgres psql -tc "SELECT 1 FROM pg_roles WHERE rolname='frithly'" | grep -q 1 || \
  $SUDO -u postgres psql -c "CREATE ROLE frithly LOGIN PASSWORD 'frithly'"
$SUDO -u postgres psql -tc "SELECT 1 FROM pg_database WHERE datname='frithly'" | grep -q 1 || \
  $SUDO -u postgres psql -c "CREATE DATABASE frithly OWNER frithly"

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
set -a; . ./.env; set +a
if [ "${SENDING_DISABLED:-0}" != 1 ]; then echo "   Warning: SENDING_DISABLED is not 1 in .env; this machine could send email."; fi

echo "5/6 Install, migrate, build"
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm --filter @frithly/web build

echo "6/6 Start"
mkdir -p logs
pkill -f "next start" 2>/dev/null || true
pkill -f "tsx src/index.ts" 2>/dev/null || true
(cd apps/web && nohup pnpm start -p 3000 > "$APP/logs/web.log" 2>&1 &)
(cd apps/worker && nohup pnpm start > "$APP/logs/worker.log" 2>&1 &)
sleep 6
curl -fs -o /dev/null http://localhost:3000 && echo "   Web app: http://localhost:3000" || echo "   Web app is starting; see logs/web.log"
echo "   Worker log: tail -f $APP/logs/worker.log"
echo "   Sign-in codes: grep -i code $APP/logs/web.log | tail -3"
