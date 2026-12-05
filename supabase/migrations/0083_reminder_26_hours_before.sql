-- 0083 - The automatic reminder goes 26 hours before the appointment
-- (5 December 2026).
--
-- It used to go at 10:00 the day before. The salon wants it a day ahead by
-- the clock instead, and a little before the 24-hour line: the email says
-- "cancellations must be made at least 24 hours before", so a client who
-- reads it still has about two hours to cancel for free and the salon can
-- fill the time. Tuesday 14:00 -> Monday 12:00. Tuesday 09:00 -> Monday 07:00.
--
-- Still automatic for every appointment, and still off for one where
-- "Email a reminder" was unticked when it was added in the panel.
--
-- Booked, accepted or moved less than 26 hours ahead: no reminder, because
-- the confirmation (or the "moved" email) has just gone with the same
-- details. Only when the panel was told to send no confirmation does the
-- reminder go straight away, so the client still gets one email.
--
-- Reminders already waiting are moved to the new time.
--
-- Safe to run again. The check at the bottom should show three "true".

-- ═══ 1. WHEN A REMINDER GOES ═══
create or replace function reminder_time(p_date date, p_start time)
returns timestamptz language sql stable set search_path = public as $$
  select ((p_date + p_start) at time zone 'Europe/Oslo') - interval '26 hours';
$$;

-- ═══ 2. A NEW APPOINTMENT ═══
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

  v_reminder_at := reminder_time(new.date, new.start_time);
  if new.status <> 'pending' and v_remind <> 'false' and new.send_reminder then
    if v_reminder_at > now() then
      perform enqueue_message(new.id, 'reminder', v_reminder_at);
    elsif v_notify = 'false' then
      perform enqueue_message(new.id, 'reminder', now());
    end if;
  end if;

  return new;
end; $$;

-- ═══ 3. AN APPOINTMENT ACCEPTED, REJECTED, CANCELLED OR MOVED ═══
-- The same as 0075, with the new time and no reminder once it has passed.
create or replace function tg_booking_enqueue_on_update()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_reminder_at timestamptz;
begin
  if old.status = 'pending' and new.status = 'confirmed' then
    perform enqueue_message(new.id, 'request_approved');
    v_reminder_at := reminder_time(new.date, new.start_time);
    if new.send_reminder and v_reminder_at > now() then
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
    v_reminder_at := reminder_time(new.date, new.start_time);
    if new.send_reminder and v_reminder_at > now() then
      perform enqueue_message(new.id, 'reminder', v_reminder_at);
    end if;
  end if;

  return new;
end; $$;

-- ═══ 4. REMINDERS ALREADY WAITING ═══
update message_outbox o
   set send_after = reminder_time(b.date, b.start_time)
  from bookings b
 where o.booking_id = b.id
   and o.message_key = 'reminder'
   and o.status = 'pending'
   and reminder_time(b.date, b.start_time) > now();

-- ═══ CHECK ═══
select
  (select prosrc like '%reminder_time%' and prosrc not like '%10:00%'
     from pg_proc where proname = 'tg_booking_enqueue_on_insert')                 as new_bookings_26h,
  (select prosrc like '%reminder_time%' and prosrc not like '%10:00%'
     from pg_proc where proname = 'tg_booking_enqueue_on_update')                 as moved_bookings_26h,
  reminder_time(date '2026-12-08', time '14:00')
    = timestamptz '2026-12-07 12:00:00 Europe/Oslo'                               as tuesday_2pm_goes_monday_noon;
