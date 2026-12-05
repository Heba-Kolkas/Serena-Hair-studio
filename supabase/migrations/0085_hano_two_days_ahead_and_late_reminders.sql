-- 0085 - The Hano list two days ahead, and a reminder for every appointment
-- (5 December 2026).
--
-- 1. THE HANO LIST GOES TWO DAYS AHEAD, EVERY DAY. At 16:00 every day,
--    weekends included, the email lists the appointments for the day after
--    tomorrow. It used to go at 16:00 on open days only, for tomorrow up to
--    the next open day. Hano texts the client's reminder from what is in
--    Hano, so with the list two days ahead the appointments can be typed in
--    the evening before, ahead of a text that goes a day (26 hours) before
--    the appointment. Anything booked, moved or cancelled after a
--    list has gone out still comes as an "Update Hano" email within ten
--    minutes, as before.
--    How far ahead is the setting hano_days_ahead (2). If Hano's text turns
--    out to go 48 hours before, it becomes 3 (one line, no migration).
--    A day already listed, or copied from Hano, is never listed again, so the
--    switch-over sends nothing twice: 6, 7 and 8-11 December are done already.
--    The panel's Hano list and its badge follow the same days.
--
-- 2. A LATE BOOKING STILL GETS ITS REMINDER. The reminder goes 26 hours
--    before (0083). Booked, accepted or moved less than 26 hours ahead,
--    there used to be none. Now it goes 3 hours before the appointment, and
--    with less than 3 hours to go it goes a couple of minutes after the
--    confirmation. Only an appointment that has already started gets none.
--    "Email a reminder" unticked in the panel still means none.
--
-- 3. MOVED AFTER THE REMINDER WENT: a new one goes for the new time. Until
--    now the first reminder blocked a second for the same appointment. There
--    is still never more than one waiting per appointment. A request still
--    waiting for the salon's answer gets no reminder when it is moved; it
--    gets one when it is accepted.
--
-- Nothing already queued changes: every upcoming appointment with an email
-- already has its reminder waiting.
--
-- Safe to run again. The check at the bottom should show seven "true".

-- ═══ 1. THE HANO LIST: THE DAY AFTER TOMORROW, EVERY DAY ═══
insert into app_settings (key, value)
select 'hano_days_ahead', '2'
 where not exists (select 1 from app_settings where key = 'hano_days_ahead');

-- The days the list covers: tomorrow and the day after (hano_days_ahead,
-- 1 to 7). Used by the 16:00 email, the panel's Hano list and its badge.
create or replace function hano_upcoming_dates(p_today date)
returns date[] language sql stable security definer set search_path = public as $$
  select array_agg((p_today + i)::date order by i)
    from generate_series(1, (
      select least(greatest(coalesce(max(
               case when trim(value) ~ '^[0-9]+$' then trim(value)::int end), 2), 1), 7)
        from app_settings where key = 'hano_days_ahead')) as i;
$$;

-- As in 0061, without "only on open days": every day from 16:00 (hano_digest_hour),
-- the covered days no list has gone out for yet.
create or replace function hano_mail_due()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_now    timestamp := now() at time zone 'Europe/Oslo';
  v_today  date := (now() at time zone 'Europe/Oslo')::date;
  v_hour   int := coalesce((select value::int from app_settings where key = 'hano_digest_hour'), 16);
  v_dates  date[];
  v_digest jsonb;
  v_alerts jsonb;
begin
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

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'kind', a.kind, 'date', a.appointment_date, 'detail', a.detail)
           order by a.created_at), '[]'::jsonb)
    into v_alerts
    from hano_alerts a where a.sent_at is null;

  return jsonb_build_object(
    'email', (select value from app_settings where key = 'hano_email'),
    'site', get_site_url(),
    'digest', v_digest,
    'alerts', v_alerts);
end; $$;

-- ═══ 2. WHEN A REMINDER GOES ═══
-- 26 hours before; if that has passed, 3 hours before; if that has passed
-- too, in two minutes (after the confirmation, which waits 30 seconds); once
-- the appointment has started, never (null).
create or replace function reminder_send_at(p_date date, p_start time)
returns timestamptz language sql stable set search_path = public as $$
  with t as (select ((p_date + p_start) at time zone 'Europe/Oslo') as starts)
  select case
           when reminder_time(p_date, p_start) > now() then reminder_time(p_date, p_start)
           when t.starts - interval '3 hours' > now() + interval '2 minutes' then t.starts - interval '3 hours'
           when t.starts > now() then now() + interval '2 minutes'
         end
    from t;
$$;

-- A new appointment. As 0083, with the reminder for late bookings, and none
-- for an appointment added as cancelled.
create or replace function tg_booking_enqueue_on_insert()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_reminder_at timestamptz;
  v_notify text := coalesce(nullif(current_setting('app.booking_notify', true), ''), 'true');
  v_remind text := coalesce(nullif(current_setting('app.booking_remind', true), ''), v_notify);
begin
  if v_notify <> 'false' then
    perform enqueue_message(
      new.id,
      case when new.status = 'pending' then 'request_received' else 'booking_confirmed' end);
  end if;

  v_reminder_at := reminder_send_at(new.date, new.start_time);
  if new.status not in ('pending', 'cancelled') and v_remind <> 'false'
     and new.send_reminder and v_reminder_at is not null then
    perform enqueue_message(new.id, 'reminder', v_reminder_at);
  end if;

  return new;
end; $$;

-- Accepted, rejected, cancelled or moved. As 0083, with reminder_send_at.
create or replace function tg_booking_enqueue_on_update()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_reminder_at timestamptz;
begin
  if old.status = 'pending' and new.status = 'confirmed' then
    perform enqueue_message(new.id, 'request_approved');
    v_reminder_at := reminder_send_at(new.date, new.start_time);
    if new.send_reminder and v_reminder_at is not null then
      perform enqueue_message(new.id, 'reminder', v_reminder_at);
    end if;
  end if;

  if old.rejected_at is null and new.rejected_at is not null then
    perform enqueue_message(new.id, 'request_rejected');
    update message_outbox set status = 'cancelled'
      where booking_id = new.id and status = 'pending' and message_key = 'reminder';
  end if;

  if old.status <> 'cancelled' and new.status = 'cancelled' and new.rejected_at is null then
    if coalesce(current_setting('app.booking_notify', true), 'true') <> 'false' then
      perform enqueue_message(new.id,
        case when new.cancelled_by_staff then 'cancelled_by_salon' else 'cancelled_by_client' end);
    end if;
    update message_outbox set status = 'cancelled'
      where booking_id = new.id and status = 'pending' and message_key = 'reminder';
  end if;

  if (old.date <> new.date or old.start_time <> new.start_time)
     and new.status not in ('cancelled') then
    perform enqueue_message(new.id, 'rescheduled');
    delete from message_outbox
      where booking_id = new.id and message_key = 'reminder' and status = 'pending';
    v_reminder_at := reminder_send_at(new.date, new.start_time);
    if new.status <> 'pending' and new.send_reminder and v_reminder_at is not null then
      perform enqueue_message(new.id, 'reminder', v_reminder_at);
    end if;
  end if;

  return new;
end; $$;

-- ═══ 3. A NEW REMINDER AFTER A MOVE ═══
-- The queue let each appointment have each kind of email once. Reminders are
-- now limited to one waiting at a time instead, so one that has gone out no
-- longer blocks the one for the new time. The sent-email log likewise records
-- the second one (as 0080 does for reminders sent by hand).
create unique index if not exists message_outbox_once_v2
  on message_outbox (booking_id, message_key)
  where booking_id is not null and status <> 'cancelled' and message_key <> 'reminder';
create unique index if not exists message_outbox_one_reminder_waiting
  on message_outbox (booking_id)
  where booking_id is not null and message_key = 'reminder' and status = 'pending';
drop index if exists message_outbox_once_idx;
alter index message_outbox_once_v2 rename to message_outbox_once_idx;

create unique index if not exists sent_messages_once_v3
  on sent_messages (booking_id, message_key, channel)
  where booking_id is not null and status = 'sent' and message_key not in ('reminder', 'reminder_manual');
drop index if exists sent_messages_once;
alter index sent_messages_once_v3 rename to sent_messages_once;

-- ═══ CHECK ═══
select
  hano_upcoming_dates(date '2026-12-11') = array[date '2026-12-12', date '2026-12-13']  as friday_lists_sunday,
  (select prosrc not like '%salon_day%' from pg_proc where proname = 'hano_mail_due')    as list_goes_every_day,
  reminder_send_at(current_date + 30, time '14:00')
    = reminder_time(current_date + 30, time '14:00')                                    as far_ahead_still_26h,
  reminder_send_at((now() at time zone 'Europe/Oslo' + interval '10 hours')::date,
                   (now() at time zone 'Europe/Oslo' + interval '10 hours')::time)
    between now() + interval '6 hours 59 minutes' and now() + interval '7 hours 1 minute' as booked_10h_ahead_goes_3h_before,
  reminder_send_at((now() at time zone 'Europe/Oslo' - interval '1 hour')::date,
                   (now() at time zone 'Europe/Oslo' - interval '1 hour')::time) is null  as started_gets_none,
  (select indexdef like '%status = ''pending''%' from pg_indexes
    where indexname = 'message_outbox_one_reminder_waiting')                             as one_reminder_waiting,
  (select indexdef like '%reminder_manual%' and indexdef like '%''reminder''%' from pg_indexes
    where indexname = 'sent_messages_once')                                              as second_reminder_logged;
