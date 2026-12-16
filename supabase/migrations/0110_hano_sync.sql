-- 0110 - Appointments go into Hano by themselves (16 December 2026).
--
-- EG gave the salon a key to Hano's API. From now on our system - the one
-- that counts - keeps Hano in step for Hassan, Kani and Hadi:
--   * a confirmed appointment is put into Hano (or, if someone already typed
--     it in, the one in Hano is linked to it - never a second copy);
--   * moved in our system -> moved in Hano; length or service changed ->
--     replaced in Hano;
--   * cancelled in our system -> deleted from Hano.
-- Hano is told to send NO emails for these (no confirmation, no reminder
-- email); only its reminder text 24 hours before stays on. Our system sends
-- every email.
--
-- The work itself is done by the edge function hano-sync. It runs straight
-- after a booking is made or changed, and every 5 minutes to catch up.
-- It looks 21 days ahead (the furthest Hano shows); later appointments are
-- handled as they come within 21 days.
--
-- What staff notice:
--   * appointments it has put into Hano are ticked on the panel's Hano list,
--     and the 16:00 list email marks them "already in Hano";
--   * the 20:00 report and the cancellation emails only mention what it could
--     NOT do (Hano refused the time, or the stylist is not in Hano), so those
--     still get typed in by hand as before.
--
-- Starts switched OFF (app_settings 'hano_sync'); it is switched on once the
-- first run has been checked. Safe to run more than once. The check at the
-- bottom should show "true" six times.

create or replace function pg_temp.patch_fn(p_fn regprocedure, p_from text, p_to text)
returns void language plpgsql as $$
declare v_def text := pg_get_functiondef(p_fn);
begin
  if position(p_to in v_def) > 0 then return; end if;          -- already done
  if position(p_from in v_def) = 0 then
    raise exception 'Could not find the text to change in %: %', p_fn, p_from;
  end if;
  execute replace(v_def, p_from, p_to);
end; $$;

-- ═══ 1. WHERE EACH APPOINTMENT IS IN HANO ═══
alter table bookings add column if not exists hano_activity_id     integer;     -- the appointment's id in Hano
alter table bookings add column if not exists hano_sync_sig        text;        -- what Hano was last given ('removed' once deleted)
alter table bookings add column if not exists hano_sync_error      text;        -- why the last try failed
alter table bookings add column if not exists hano_sync_tries      integer not null default 0;
alter table bookings add column if not exists hano_sync_at         timestamptz;
alter table bookings add column if not exists hano_sync_claimed_at timestamptz; -- being worked on right now

-- Our stylists in Hano (ids from Hano, 16 Dec 2026). Taniya, Heba and Pati
-- are not in Hano, so theirs stay on the lists to type in by hand.
alter table staff add column if not exists hano_resource_id integer;
update staff set hano_resource_id = 1 where id = 'd7bfb0ca-37c0-419f-84f2-5194bddd8e61' and hano_resource_id is null; -- Hassan
update staff set hano_resource_id = 2 where id = 'fc26fafc-67e2-4677-bf6b-6b4fd36bc7a0' and hano_resource_id is null; -- Kani
update staff set hano_resource_id = 3 where id = 'bfa18d3d-fe40-46f3-8f91-9d7c98c28f71' and hano_resource_id is null; -- Hadi

insert into app_settings (key, value) values ('hano_sync', 'off') on conflict (key) do nothing;

create or replace function hano_sync_sig_of(p_resource integer, p_date date, p_start time, p_end time, p_service uuid)
returns text language sql immutable as $$
  select p_resource || '|' || p_date || '|' || to_char(p_start, 'HH24:MI') || '|' || to_char(p_end, 'HH24:MI') || '|' || p_service;
$$;

-- Is the sync on, and is this stylist in Hano?
create or replace function hano_sync_handles(p_staff_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select value from app_settings where key = 'hano_sync'), 'off') = 'on'
     and exists (select 1 from staff where id = p_staff_id and hano_resource_id is not null);
$$;

-- ═══ 2. WHAT NEEDS DOING ═══
-- Hands the function up to p_limit appointments to put in, change or remove,
-- and marks them as being worked on so two runs never do the same one.
create or replace function hano_sync_claim(p_limit integer default 12)
returns table (id uuid, op text, ref text, hano_activity_id integer, hano_resource_id integer, staff_id uuid,
               date date, start_time text, end_time text, service_id uuid, service text, addons text,
               sig text, old_sig text, customer_name text, customer_phone text, customer_email text)
language plpgsql security definer set search_path = public as $$
declare
  v_now   timestamp := now() at time zone 'Europe/Oslo';
  v_today date := (now() at time zone 'Europe/Oslo')::date;
begin
  if coalesce((select value from app_settings where key = 'hano_sync'), 'off') = 'off' then return; end if;
  return query
  with c as (
    select b.id
      from bookings b
      join staff st on st.id = b.staff_id
     where st.hano_resource_id is not null
       and not coalesce(b.is_test, false)
       and b.date between v_today and v_today + 20
       and b.date + b.start_time > v_now
       and (b.hano_sync_claimed_at is null or b.hano_sync_claimed_at < now() - interval '3 minutes')
       -- after a failure: wait 5 min, then 10, ... up to an hour between tries
       and (b.hano_sync_tries = 0 or b.hano_sync_at < now() - make_interval(mins => 5 * least(b.hano_sync_tries, 12)))
       and ((b.status in ('confirmed', 'arrived')
             and (b.hano_activity_id is null
                  or b.hano_sync_sig is distinct from hano_sync_sig_of(st.hano_resource_id, b.date, b.start_time, b.end_time, b.service_id)))
            or (b.status = 'cancelled' and coalesce(b.hano_sync_sig, '') <> 'removed'))
     order by b.date, b.start_time
     limit greatest(coalesce(p_limit, 12), 1)
     for update of b skip locked)
  update bookings b set hano_sync_claimed_at = now()
    from c, staff st, services sv
   where b.id = c.id and st.id = b.staff_id and sv.id = b.service_id
  returning b.id,
            (case when b.status = 'cancelled' then 'remove' else 'put' end)::text,
            upper(b.booking_ref)::text,
            b.hano_activity_id,
            st.hano_resource_id,
            b.staff_id,
            b.date,
            to_char(b.start_time, 'HH24:MI'),
            to_char(b.end_time, 'HH24:MI'),
            b.service_id,
            sv.name::text,
            booking_addons_label(b.id),
            hano_sync_sig_of(st.hano_resource_id, b.date, b.start_time, b.end_time, b.service_id),
            b.hano_sync_sig,
            b.customer_name::text,
            b.customer_phone::text,
            b.customer_email::text;
end; $$;

-- The function reports back. Done: remember Hano's id, tick it on the Hano
-- list, and drop the "update Hano by hand" alerts it has taken care of.
create or replace function hano_sync_done(p_id uuid, p_ok boolean, p_op text, p_activity_id integer, p_sig text, p_error text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_ok and p_op = 'put' then
    update bookings
       set hano_activity_id = p_activity_id, hano_sync_sig = p_sig, hano_sync_error = null, hano_sync_tries = 0,
           hano_sync_at = now(), hano_sync_claimed_at = null,
           hano_added_at = coalesce(hano_added_at, now()), hano_changed_at = null, hano_change = null
     where id = p_id;
    update hano_alerts set sent_at = now()
     where booking_id = p_id and sent_at is null and kind in ('new', 'moved', 'edited');
  elsif p_ok and p_op = 'remove' then
    update bookings
       set hano_activity_id = null, hano_sync_sig = 'removed', hano_sync_error = null, hano_sync_tries = 0,
           hano_sync_at = now(), hano_sync_claimed_at = null, hano_changed_at = null, hano_change = null
     where id = p_id;
    -- (a late cancellation's alert stays: the fee is still charged in Hano)
    update hano_alerts set sent_at = now()
     where booking_id = p_id and sent_at is null and kind in ('new', 'moved', 'edited', 'cancelled');
  else
    update bookings
       set hano_sync_error = left(coalesce(p_error, 'failed'), 500), hano_sync_tries = hano_sync_tries + 1,
           hano_sync_at = now(), hano_sync_claimed_at = null
     where id = p_id;
  end if;
end; $$;

revoke all on function hano_sync_claim(integer) from public, anon, authenticated;
revoke all on function hano_sync_done(uuid, boolean, text, integer, text, text) from public, anon, authenticated;
revoke all on function hano_sync_handles(uuid) from public, anon, authenticated;
grant execute on function hano_sync_claim(integer) to service_role;
grant execute on function hano_sync_done(uuid, boolean, text, integer, text, text) to service_role;

-- ═══ 3. RUN STRAIGHT AWAY, AND EVERY 5 MINUTES ═══
create or replace function hano_sync_kick()
returns void language plpgsql security definer set search_path = public as $$
declare v_anon text; v_key text;
begin
  if coalesce((select value from app_settings where key = 'hano_sync'), 'off') = 'off' then return; end if;
  select decrypted_secret into v_anon from vault.decrypted_secrets where name = 'outbox_anon_key';
  select decrypted_secret into v_key  from vault.decrypted_secrets where name = 'outbox_secret';
  if v_anon is null or v_key is null then return; end if;
  perform net.http_post(
    url := 'https://drejwxijygwwhnfpgxvl.supabase.co/functions/v1/hano-sync',
    headers := jsonb_build_object('Content-Type', 'application/json',
                                  'Authorization', 'Bearer ' || v_anon, 'x-outbox-key', v_key),
    body := '{"action":"tick"}'::jsonb,
    timeout_milliseconds := 120000);
end; $$;
revoke all on function hano_sync_kick() from public, anon, authenticated;

create or replace function tg_booking_hano_sync()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.is_test, false) then return null; end if;
  if (tg_op = 'INSERT' and new.status in ('confirmed', 'arrived'))
     or (tg_op = 'UPDATE' and (new.status is distinct from old.status
                               or new.date is distinct from old.date
                               or new.start_time is distinct from old.start_time
                               or new.end_time is distinct from old.end_time
                               or new.staff_id is distinct from old.staff_id
                               or new.service_id is distinct from old.service_id)) then
    perform hano_sync_kick();
  end if;
  return null;
end; $$;

drop trigger if exists booking_hano_sync on bookings;
create trigger booking_hano_sync after insert or update on bookings
  for each row execute function tg_booking_hano_sync();

select cron.unschedule('hano-sync') where exists (select 1 from cron.job where jobname = 'hano-sync');
select cron.schedule('hano-sync', '*/5 * * * *', 'select hano_sync_kick()');

-- ═══ 4. THE EMAILS ONLY ASK FOR WHAT IT COULD NOT DO ═══
-- Cancellations: the sync takes it out of Hano within a minute or two, so a
-- fresh one is held back for 10 minutes; if it is still not done, the email
-- goes as before.
select pg_temp.patch_fn('hano_mail_due()'::regprocedure,
  $a$     and (a.kind = 'late_cancelled' or a.appointment_date <= v_today + 7);$a$,
  $b$     and (a.kind = 'late_cancelled' or a.appointment_date <= v_today + 7)
     and not (a.kind = 'cancelled' and a.created_at > now() - interval '10 minutes' and hano_sync_handles(b.staff_id));$b$);

-- The 20:00 report: appointments already put into Hano are left out.
select pg_temp.patch_fn('hano_mail_due()'::regprocedure,
  $a$and b.date >= v_today$a$,
  $b$and b.date >= v_today and b.hano_activity_id is null$b$);

-- The 16:00 list: says which are already in Hano.
select pg_temp.patch_fn('hano_mail_due()'::regprocedure,
  $a$'ref', upper(b.booking_ref))$a$,
  $b$'ref', upper(b.booking_ref), 'in_hano', b.hano_activity_id is not null)$b$);

-- ═══ CHECK ═══
select
  exists (select 1 from information_schema.columns where table_name = 'bookings' and column_name = 'hano_activity_id')      as columns_added,
  (select count(*) from staff where hano_resource_id is not null) = 3                                                       as three_stylists_linked,
  exists (select 1 from pg_trigger where tgname = 'booking_hano_sync' and tgrelid = 'bookings'::regclass)                   as runs_after_changes,
  exists (select 1 from cron.job where jobname = 'hano-sync')                                                               as runs_every_5_minutes,
  (select prosrc like '%hano_sync_handles%' and prosrc like '%in_hano%' and prosrc like '%hano_activity_id is null%'
     from pg_proc where proname = 'hano_mail_due')                                                                          as emails_updated,
  (select value from app_settings where key = 'hano_sync') = 'off'                                                          as starts_switched_off;
