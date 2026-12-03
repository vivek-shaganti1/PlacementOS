#!/usr/bin/env bash
# Applies the migrations a database has not had yet, in order, and records each in private.schema_ledger.
# Run by .github/workflows/migrate.yml after a merge to main; also usable by hand: SUPABASE_DB_URL=... bash scripts/migrate-prod.sh
#
# Refuses to guess: a database without the ledger (from 20261203000000_automation.sql, applied by hand once) gets nothing.
# DRY_RUN=1 lists what would be applied and changes nothing.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
dir="${MIGRATIONS_DIR:-$root/supabase/migrations}"
: "${SUPABASE_DB_URL:?SUPABASE_DB_URL is not set}"
q() { psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -X -q -At "$@"; }

if [ "$(q -c "select to_regclass('private.schema_ledger') is not null")" != "t" ]; then
  echo "::error::This database has no private.schema_ledger. Apply supabase/migrations/20261203000000_automation.sql by hand once (docs/ENGINEERING.md); after that, new migrations are applied automatically."
  exit 1
fi

applied="$(q -c "select name from private.schema_ledger")"
pending=()
for f in "$dir"/*.sql; do
  name="$(basename "$f" .sql)"
  [[ "$name" =~ ^[0-9]{14}_[a-z0-9_]+$ ]] || { echo "::error::Migration file name not allowed: $name"; exit 1; }
  grep -qxF "$name" <<<"$applied" || pending+=("$f")
done

if [ ${#pending[@]} -eq 0 ]; then
  echo "Nothing to apply: the database has every migration."
  exit 0
fi
# Only migrations newer than the newest one applied: an older file that was never recorded means someone skipped the
# ledger, and running it now could undo later work.
newest="$(q -c "select max(name) from private.schema_ledger")"
for f in "${pending[@]}"; do
  if [[ "$(basename "$f" .sql)" < "$newest" ]]; then
    echo "::error::$(basename "$f") is older than $newest but was never recorded. Check it by hand; nothing was applied."
    exit 1
  fi
done

for f in "${pending[@]}"; do
  name="$(basename "$f" .sql)"
  if [ "${DRY_RUN:-}" = 1 ]; then echo "would apply $name"; continue; fi
  echo "applying $name"
  q -f "$f"
  q -c "insert into private.schema_ledger (name, applied_by) values ('$name', 'migrate.yml') on conflict do nothing"
  echo "applied $name"
done
