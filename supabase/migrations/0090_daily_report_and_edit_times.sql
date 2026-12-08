-- 0090 - One report of the day's new bookings at 20:00, cancellations still
-- straight away; and the panel's Edit screen can change an appointment's
-- day, start and end (5 December 2026, asked by the salon).
--
-- 1. THE DAILY REPORT
--    Until now every new booking, move or change for a day whose Hano list
--    had gone out came as its own "Update Hano" email. Now:
--      * at 20:00 (app_settings 'hano_report_hour') one email lists every
--        appointment booked since the last report - online or in the panel,
--        for any upcoming day - and the moves and changes, so it can all go
--        into Hano at once. Nothing booked, nothing sent.
--      * cancellations and late cancellations still come the moment they
--        happen.
--    The 16:00 Hano list for the day after tomorrow is unchanged.
--
-- 2. CHANGING THE TIME IN EDIT
--    staff_update_booking_time: the day, the start and the end, any of them.
--    The end can be set freely (a longer or shorter appointment). The client
--    is emailed the new time when the day or start changes, and the reminder
--    follows, as with Move. Overlaps and blocked time are refused unless the
--    stylist may overlap by hand, the same rule as New booking.
--
-- 3. MOVE KEEPS THE LENGTH
--    Move reset every appointment to the service's basic length, so a colour
--    with an add-on, or one made longer by hand, shrank when it was moved.
--    Now it keeps its length unless the service is changed.
--
-- Safe to run once. The check at the bottom should show four "true".

create or replace function pg_temp.patch_fn(p_fn regprocedure, p_from text, p_to text)
returns void language plpgsql as $$
declare v_def text := pg_get_functiondef(p_fn);
begin
  if position(p_from in v_def) = 0 then
    raise exception 'Could not find the text to change in %: %', p_fn, p_from;
  end if;
  execute replace(v_def, p_from, p_to);
end; $$;

-- ═══ 1. THE DAILY REPORT ═══
create table if not exists hano_daily_report (
  report_date  date primary key,          -- the Oslo day it went out
  window_from  timestamptz not null,      -- bookings made from ...
  window_to    timestamptz not null,      -- ... up to here
  claimed_at   timestamptz not null default now(),
  sent_at      timestamptz,
  recipient    text,                      -- null when there was nothing to send
  appointments int
);
alter table hano_daily_report enable row level security;

insert into app_settings (key, value) values ('hano_report_hour', '20')
on conflict (key) do nothing;

-- The first report starts from the moment this runs: the appointments copied
-- over from Hano today, and today's earlier bookings, are in Hano already.
insert into hano_daily_report (report_date, window_from, window_to, sent_at, appointments)
values ((now() at time zone 'Europe/Oslo')::date - 1, now(), now(), now(), 0)
on conflict (report_date) do nothing;

create or replace function hano_mail_due()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_now    timestamp := now() at time zone 'Europe/Oslo';
  v_today  date := (now() at time zone 'Europe/Oslo')::date;
  v_hour   int := coalesce((select value::int from app_settings where key = 'hano_digest_hour'), 16);
  v_rhour  int := coalesce((select nullif(value, '')::int from app_settings where key = 'hano_report_hour'), 20);
  v_dates  date[];
  v_digest jsonb;
  v_alerts jsonb;
  v_report jsonb;
  v_from   timestamptz;
  v_to     timestamptz;
  v_ids    uuid[];
  v_new    jsonb;
  v_changes jsonb;
begin
  -- The Hano list (unchanged).
  if extract(hour from v_now) >= v_hour then
    select array_agg(d order by d) into v_dates
      from unnest(hano_upcoming_dates(v_today)) as d
     where not exists (select 1 from hano_digest_log l where l.target_date = d);
    if v_dates is not null then
      insert into hano_digest_log (target_date) select unnest(v_dates) on conflict do nothing;
      select jsonb_build_object(
               'dates', to_jsonb(v_dates),
               'rows', coalesce(jsonb_agg(jsonb_build_object(
                  'date', b.date, 'start', to_char(b.start_time, 'HH24:MI'), 'end', to_char(b.end_time, 'HH24:MI'),
                  'staff', st.name, 'client', b.customer_name, 'phone', b.customer_phone,
                  'client_email', nullif(trim(b.customer_email), ''),
                  'service', sv.name, 'addons', booking_addons_label(b.id), 'notes', b.notes,
                  'ref', upper(b.booking_ref))
                  order by b.date, st.sort_order, b.start_time), '[]'::jsonb))
        into v_digest
        from bookings b
        join staff st on st.id = b.staff_id
        join services sv on sv.id = b.service_id
       where b.date = any(v_dates) and not b.is_test and b.status not in ('cancelled', 'pending');
      if v_digest is null then
        v_digest := jsonb_build_object('dates', to_jsonb(v_dates), 'rows', '[]'::jsonb);
      end if;
    end if;
  end if;

  -- The day's report (0090), once a day from 20:00. A claim that never
  -- finished is tried again after half an hour.
  if extract(hour from v_now) >= v_rhour then
    delete from hano_daily_report
     where report_date = v_today and sent_at is null and claimed_at < now() - interval '30 minutes';
    if not exists (select 1 from hano_daily_report where report_date = v_today) then
      v_from := coalesce((select max(window_to) from hano_daily_report where sent_at is not null),
                         v_today::timestamp at time zone 'Europe/Oslo');
      v_to := now();

      -- New bookings, moves and changes waiting for this report.
      select coalesce(array_agg(a.id), '{}'::uuid[]) into v_ids
        from hano_alerts a
       where a.sent_at is null and a.kind in ('new', 'moved', 'edited') and a.created_at < v_to;

      select coalesce(jsonb_agg(jsonb_build_object(
               'date', b.date, 'start', to_char(b.start_time, 'HH24:MI'), 'end', to_char(b.end_time, 'HH24:MI'),
               'staff', st.name, 'client', b.customer_name, 'phone', b.customer_phone,
               'client_email', nullif(trim(b.customer_email), ''),
               'service', sv.name, 'addons', booking_addons_label(b.id), 'notes', b.notes,
               'ref', upper(b.booking_ref),
               'source', case when b.terms_version is not null then 'online' else 'panel' end,
               'booked_at', to_char(b.created_at at time zone 'Europe/Oslo', 'HH24:MI'))
               order by b.date, st.sort_order, b.start_time), '[]'::jsonb)
        into v_new
        from bookings b
        join staff st on st.id = b.staff_id
        join services sv on sv.id = b.service_id
       where not b.is_test and b.status not in ('cancelled', 'pending') and b.date >= v_today
         and ((b.created_at >= v_from and b.created_at < v_to)
              or b.id in (select a.booking_id from hano_alerts a where a.id = any(v_ids) and a.kind = 'new'));

      -- Moves and changes, except for bookings already listed above as new
      -- (they show as they are now) and ones cancelled since (that email
      -- has gone already).
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', a.id, 'kind', a.kind, 'date', a.appointment_date,
               'detail', a.detail
                 || case when b.id is not null
                         then E'\n' || 'Phone: ' || coalesce(nullif(trim(b.customer_phone), ''), '-')
                              || '  ·  Email: ' || coalesce(nullif(trim(b.customer_email), ''), '-')
                         else '' end)
               order by a.created_at), '[]'::jsonb)
        into v_changes
        from hano_alerts a
        left join bookings b on b.id = a.booking_id
       where a.id = any(v_ids) and a.kind in ('moved', 'edited')
         and coalesce(b.status::text, '') <> 'cancelled'
         and not coalesce(b.created_at >= v_from and b.created_at < v_to, false);

      if jsonb_array_length(v_new) = 0 and jsonb_array_length(v_changes) = 0 then
        -- Nothing to tell: no email, the day is done.
        insert into hano_daily_report (report_date, window_from, window_to, sent_at, appointments)
        values (v_today, v_from, v_to, now(), 0);
        update hano_alerts set sent_at = now() where id = any(v_ids);
      else
        insert into hano_daily_report (report_date, window_from, window_to)
        values (v_today, v_from, v_to);
        v_report := jsonb_build_object('date', v_today, 'rows', v_new, 'changes', v_changes,
                                       'alert_ids', to_jsonb(v_ids));
      end if;
    end if;
  end if;

  -- Straight away: cancellations only. New bookings, moves and changes wait
  -- for the report. Late cancellations already carry phone and email.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'kind', a.kind, 'date', a.appointment_date,
           'detail', a.detail
             || case when a.kind <> 'late_cancelled' and b.id is not null
                     then E'\n' || 'Phone: ' || coalesce(nullif(trim(b.customer_phone), ''), '-')
                          || '  ·  Email: ' || coalesce(nullif(trim(b.customer_email), ''), '-')
                     else '' end)
           order by a.created_at), '[]'::jsonb)
    into v_alerts
    from hano_alerts a
    left join bookings b on b.id = a.booking_id
   where a.sent_at is null and a.kind in ('cancelled', 'late_cancelled');

  return jsonb_build_object(
    'email', (select value from app_settings where key = 'hano_email'),
    'site', get_site_url(),
    'digest', v_digest,
    'report', v_report,
    'alerts', v_alerts);
end; $$;

create or replace function hano_report_sent(p_date date, p_alert_ids uuid[], p_recipient text, p_count int)
returns void language sql security definer set search_path = public as $$
  update hano_daily_report set sent_at = now(), recipient = p_recipient, appointments = coalesce(p_count, 0)
   where report_date = p_date;
  update hano_alerts set sent_at = now() where id = any(coalesce(p_alert_ids, '{}'::uuid[]));
$$;

-- Not sent: free the day, so the next tick tries again.
create or replace function hano_report_failed(p_date date)
returns void language sql security definer set search_path = public as $$
  delete from hano_daily_report where report_date = p_date and sent_at is null;
$$;

revoke all on function hano_report_sent(date, uuid[], text, int) from public, anon, authenticated;
revoke all on function hano_report_failed(date) from public, anon, authenticated;
grant execute on function hano_report_sent(date, uuid[], text, int) to service_role;
grant execute on function hano_report_failed(date) to service_role;

-- ═══ 2. CHANGING THE TIME IN EDIT ═══
create or replace function staff_update_booking_time(
  p_pin text, p_booking_id uuid, p_date date, p_start time, p_end time)
returns bookings language plpgsql security definer set search_path = public as $$
declare
  v_b bookings;
  v_may_overlap boolean;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;

  select * into v_b from bookings where id = p_booking_id;
  if v_b.id is null then raise exception 'Booking not found'; end if;
  if v_b.status in ('cancelled', 'completed', 'no_show') then
    raise exception 'That appointment is cancelled or finished, so its time cannot be changed';
  end if;
  if p_date is null or p_start is null or p_end is null then
    raise exception 'Give the day, the start and the end';
  end if;
  if p_end <= p_start then raise exception 'The end has to be after the start'; end if;

  select coalesce(allow_manual_overlap, false) into v_may_overlap from staff where id = v_b.staff_id;
  if not coalesce(v_may_overlap, false) then
    if exists (select 1 from bookings o
                where o.staff_id = v_b.staff_id and o.date = p_date and o.id <> v_b.id
                  and o.status <> 'cancelled'
                  and o.start_time < p_end and o.end_time > p_start) then
      raise exception 'That time overlaps another appointment for this stylist';
    end if;
    if exists (select 1 from blocked_slots s
                where s.date = p_date and (s.staff_id = v_b.staff_id or s.staff_id is null)
                  and s.start_time < p_end and s.end_time > p_start) then
      raise exception 'That time is blocked for this stylist';
    end if;
  end if;

  update bookings set date = p_date, start_time = p_start, end_time = p_end
   where id = p_booking_id
  returning * into v_b;
  return v_b;
end; $$;

revoke all on function staff_update_booking_time(text, uuid, date, time, time) from public, authenticated;
grant execute on function staff_update_booking_time(text, uuid, date, time, time) to anon, service_role;

-- ═══ 3. MOVE KEEPS THE LENGTH ═══
select pg_temp.patch_fn('admin_reschedule_booking(text, uuid, date, time, uuid, uuid)'::regprocedure,
  'end_time = p_start_time + (v_duration || '' minutes'')::interval,',
  'end_time = p_start_time + case when v_service_id = service_id then end_time - start_time else make_interval(mins => v_duration) end,');

-- ═══ CHECK ═══
select
  (select prosrc like '%hano_daily_report%' from pg_proc where proname = 'hano_mail_due')            as daily_report_on,
  (select prosrc like '%''cancelled'', ''late_cancelled''%' from pg_proc where proname = 'hano_mail_due') as only_cancellations_at_once,
  has_function_privilege('anon', 'staff_update_booking_time(text, uuid, date, time, time)', 'execute') as edit_can_change_times,
  (select prosrc like '%end_time - start_time%' from pg_proc where proname = 'admin_reschedule_booking') as move_keeps_length;
