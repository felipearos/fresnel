-- The Update button's command, relayed from the remote page: `harness-update`.
--
-- `schema.sql` takes it in a new store. On a store created before it the remote
-- page answers a press with "the hosted store needs an update first", and
-- nothing else changes. Its body holds nothing but the relay's own stamps, so
-- it needs no trigger.
--
-- Run it after the one of 20261223, whose list of kinds is shorter. It writes
-- the whole list, so it can be run again only until a later migration adds a
-- kind: after that it would take the later kind out, or fail if a row holds it.
--
-- Run by the migration owner (Supabase's `postgres`), as `schema.sql` is:
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f dashboard/remote/migrations/20261231-harness-update-command.sql
begin;

alter table ralph.command drop constraint if exists command_kind_check;
alter table ralph.command add constraint command_kind_check
  check (kind in ('control','start','restart','stop-now','resume-work','agent-start','mark-read','eval-start','eval-stop','eval-set-add','eval-set-edit','eval-set-retire','eval-set-check','eval-set-keep','eval-inbox-add','eval-inbox-start','eval-inbox-dismiss','eval-improve-propose','eval-set-calibrate','eval-proposal-open-pr','settings-propose','push-device','harness-update'));

commit;
