-- 0075 - New booking in the panel: choose the confirmation and the reminder
-- separately.
--
-- Asked for on 3 December 2026. Until now one tick, "Send the client a
-- confirmation email", turned off both emails at once. Now there are two:
--   - Email a confirmation now
--   - Email a reminder the day before
--
-- 1. bookings.send_reminder (on unless the salon says otherwise). Kept on the
--    booking so that moving the appointment later does not bring back a
--    reminder someone chose not to send.
-- 2. The two triggers that queue the emails read it. The confirmation is
--    still governed by p_notify exactly as before, and a caller that only
--    passes p_notify (the panel before this change) gets what it always got:
--    both emails or neither.
-- 3. staff_book_appointment_with_emails: the same booking as
--    staff_book_appointment, with one switch per email. It calls
--    staff_book_appointment itself, so every rule about who can be booked
--    when stays in one place.
--
-- Run it whole in the Supabase SQL editor. Safe to run twice.

begin;

alter table bookings add column if not exists send_reminder boolean not null default true;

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

  v_reminder_at := ((new.date - 1) + time '10:00') at time zone 'Europe/Oslo';
  if new.status <> 'pending' and v_remind <> 'false' and new.send_reminder then
    perform enqueue_message(new.id, 'reminder', greatest(v_reminder_at, now()));
  end if;

  return new;
end; $$;

create or replace function tg_booking_enqueue_on_update()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_reminder_at timestamptz;
begin
  if old.status = 'pending' and new.status = 'confirmed' then
    perform enqueue_message(new.id, 'request_approved');
    if new.send_reminder then
      v_reminder_at := ((new.date - 1) + time '10:00') at time zone 'Europe/Oslo';
      perform enqueue_message(new.id, 'reminder', greatest(v_reminder_at, now()));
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
    if new.send_reminder then
      v_reminder_at := ((new.date - 1) + time '10:00') at time zone 'Europe/Oslo';
      perform enqueue_message(new.id, 'reminder', greatest(v_reminder_at, now()));
    end if;
  end if;

  return new;
end; $$;

create or replace function staff_book_appointment_with_emails(
  p_pin text, p_service_id uuid, p_staff_id uuid, p_date date, p_start_time time,
  p_customer_name text, p_customer_email text, p_customer_phone text,
  p_notes text default null, p_addon_ids uuid[] default null,
  p_confirmation boolean default true, p_reminder boolean default true)
returns bookings
language plpgsql security definer set search_path = public as $$
declare v_b bookings;
begin
  -- Read by tg_booking_enqueue_on_insert, for this transaction only.
  perform set_config('app.booking_remind', coalesce(p_reminder, true)::text, true);

  v_b := staff_book_appointment(
    p_pin => p_pin, p_service_id => p_service_id, p_staff_id => p_staff_id,
    p_date => p_date, p_start_time => p_start_time,
    p_customer_name => p_customer_name, p_customer_email => p_customer_email,
    p_customer_phone => p_customer_phone, p_notes => p_notes, p_addon_ids => p_addon_ids,
    p_notify => coalesce(p_confirmation, true));

  if not coalesce(p_reminder, true) then
    update bookings set send_reminder = false where id = v_b.id returning * into v_b;
  end if;

  perform set_config('app.booking_remind', '', true);
  return v_b;
end; $$;

revoke all on function staff_book_appointment_with_emails(text, uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean) from public;
grant execute on function staff_book_appointment_with_emails(text, uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean) to anon, authenticated;

commit;

-- Should print: true, true
select exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'bookings' and column_name = 'send_reminder') as reminder_choice_saved,
       has_function_privilege('anon', 'public.staff_book_appointment_with_emails(text, uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean)', 'execute') as panel_can_call;
