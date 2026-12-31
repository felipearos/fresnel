-- The push devices' command, relayed from the remote page (#871):
-- `push-device`, and the trigger that empties its body once it has ended.
--
-- `schema.sql` creates both for a new store. On a store created before them
-- the remote page answers any change to a push device with "the hosted store
-- needs an update first", and nothing else changes. One transaction, so the
-- store never takes the kind without the trigger.
--
-- Do not run it on a store that has a later migration, such as
-- 20261231-harness-update-command.sql: this one writes the whole list of kinds
-- as it was, so it would take the later kinds out, or fail if a row holds one.
-- Until then it can be run again.
--
-- Run by the migration owner (Supabase's `postgres`), as `schema.sql` is:
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f dashboard/remote/migrations/20261223-push-device-command.sql
begin;

-- A `push-device` command's body holds a device's push address and keys, which
-- are secrets, and a finished row is kept for 30 days. So its body is emptied
-- by the same update that ends it, whoever makes it. Triggers fire in name
-- order: this one sorts after `command_web_expire_only`, which compares the
-- whole row and would refuse an expiry that also changed the body.
create or replace function ralph.command_wipe_push_body() returns trigger
  language plpgsql
  set search_path = ''
as $$
begin
  new.body := '{}'::jsonb;
  return new;
end
$$;
revoke execute on function ralph.command_wipe_push_body() from public, anon, authenticated, service_role;

drop trigger if exists command_wipe_push_body on ralph.command;
create trigger command_wipe_push_body
  before update on ralph.command
  for each row when (new.kind = 'push-device' and new.state in ('done', 'refused', 'failed', 'expired'))
  execute function ralph.command_wipe_push_body();

alter table ralph.command drop constraint if exists command_kind_check;
alter table ralph.command add constraint command_kind_check
  check (kind in ('control','start','restart','stop-now','resume-work','agent-start','mark-read','eval-start','eval-stop','eval-set-add','eval-set-edit','eval-set-retire','eval-set-check','eval-set-keep','eval-inbox-add','eval-inbox-start','eval-inbox-dismiss','eval-improve-propose','eval-set-calibrate','eval-proposal-open-pr','settings-propose','push-device'));

commit;
