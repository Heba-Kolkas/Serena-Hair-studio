-- 0108 - Booking again: she chooses which of her other appointments to cancel,
-- and they really are cancelled (10 December 2026, the salon: "after someone
-- books make sure if they want to cancel the before appointment and if yes
-- let them cancel it ... its sending emails that ur previous appointment was
-- cancelled and it isn't").
--
--   * "Book this one, cancel the other" only ever emailed her a link - nothing
--     was cancelled unless she pressed Cancel in that email, so old
--     appointments stayed booked. And when she had more than one, nothing said
--     which "other" was meant.
--   * Now, straight after booking, the page lists her other appointments still
--     to come (same email AND same phone number as the new one) and she ticks
--     the ones to cancel. They are cancelled there and then, by the same rules
--     as cancelling from her email (a fee only if it is less than 24 hours
--     away, and she is told so first). Shown only to whoever has just made
--     the booking.
--   * The same list comes after booking from a waiting-list email, instead of
--     cancelling one automatically - she had two colours booked today and the
--     wrong one would have gone.
--   * Cancelling from the owner area's bookings list did not record WHEN it was
--     cancelled, so the waiting list was never told about that time (one
--     appointment, 15 December, cancelled at 18:14 today). Every cancellation
--     now records the time, whichever way it is done, and that one is fixed.
--   * In the panel, "Book" on the waiting list asks about the appointment with
--     the stylist she was waiting for first.
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show three "true"; the last one tries it on made-up appointments
-- (at odd times like 07:13, so they never meet a real booking) and undoes
-- them again.

-- ═══ 1. EVERY CANCELLATION RECORDS WHEN ═══
create or replace function tg_booking_cancelled_at()
returns trigger language plpgsql as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' and new.cancelled_at is null then
    new.cancelled_at := now();
  end if;
  return new;
end; $$;
drop trigger if exists booking_cancelled_at on bookings;
create trigger booking_cancelled_at before update of status on bookings
  for each row execute function tg_booking_cancelled_at();

-- The one cancelled today without a time: now, so the waiting list hears of it.
update bookings set cancelled_at = now() where status = 'cancelled' and cancelled_at is null;

-- ═══ 2. HER OTHER APPOINTMENTS, RIGHT AFTER SHE BOOKS ═══
-- Only for whoever has just made a booking (its id and reference, made in the
-- last two hours), and only appointments with the same email AND phone number.
create or replace function my_other_appointments(p_booking_id uuid, p_booking_ref text)
returns table (id uuid, appt_date date, appt_start time, service_name text, staff_name text, late boolean)
language plpgsql stable security definer set search_path = public as $$
declare v_new bookings; v_notice int;
begin
  select * into v_new from bookings b
   where b.id = p_booking_id and lower(b.booking_ref) = lower(trim(coalesce(p_booking_ref, '')))
     and b.created_at > now() - interval '2 hours';
  if v_new.id is null or coalesce(trim(v_new.customer_email), '') = '' then return; end if;
  select p.notice_hours into v_notice from get_cancellation_policy() p;
  return query
    select o.id, o.date, o.start_time, sv.name, st.name,
           ((o.date + o.start_time) at time zone 'Europe/Oslo') < now() + make_interval(hours => coalesce(v_notice, 24))
      from bookings o
      join services sv on sv.id = o.service_id
      left join staff st on st.id = o.staff_id
     where o.id <> v_new.id
       and o.status in ('pending', 'confirmed')
       and (o.status <> 'pending' or o.hold_expires_at is null or o.hold_expires_at > now())
       and (o.date + o.start_time) at time zone 'Europe/Oslo' > now()
       and lower(trim(o.customer_email)) = lower(trim(v_new.customer_email))
       and phone_key(o.customer_phone) = phone_key(v_new.customer_phone)
     order by o.date, o.start_time;
end; $$;

-- Cancel one of them: checked the same way, then cancelled exactly as if she
-- had pressed Cancel in her email (client_cancel_booking).
create or replace function cancel_my_other_appointment(p_booking_id uuid, p_booking_ref text, p_other_id uuid)
returns table (status text, late_cancellation boolean, cancellation_fee numeric)
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from my_other_appointments(p_booking_id, p_booking_ref) m where m.id = p_other_id) then
    raise exception 'We could not find that appointment';
  end if;
  return query select * from client_cancel_booking(p_other_id);
end; $$;

revoke all on function my_other_appointments(uuid, text), cancel_my_other_appointment(uuid, text, uuid) from public, authenticated;
grant execute on function my_other_appointments(uuid, text), cancel_my_other_appointment(uuid, text, uuid) to anon, service_role;

-- ═══ 3. THE PANEL ASKS ABOUT THE RIGHT ONE FIRST ═══
-- Waiting for a time with Hassan, she had colours with Kani and with Hassan:
-- the one with the stylist she was waiting for comes first.
create or replace function waitlist_swap_target(p_entry_id uuid, p_after_date date, p_after_time time, p_not uuid default null)
returns bookings language sql stable security definer set search_path = public as $$
  select b.* from bookings b join waitlist_entries w on w.id = p_entry_id
   where b.service_id = w.service_id
     and b.status in ('pending', 'confirmed')
     and (b.status <> 'pending' or b.hold_expires_at is null or b.hold_expires_at > now())
     and (p_not is null or b.id <> p_not)
     and (b.date + b.start_time) > (p_after_date + p_after_time)
     and (b.date + b.start_time) at time zone 'Europe/Oslo' > now()
     and ((length(coalesce(phone_key(w.customer_phone), '')) >= 8
           and phone_key(b.customer_phone) = phone_key(w.customer_phone))
          or (coalesce(trim(w.customer_email), '') <> ''
              and lower(trim(b.customer_email)) = lower(trim(w.customer_email))))
   order by (w.staff_id is not null and b.staff_id = w.staff_id) desc, b.date, b.start_time
   limit 1;
$$;
revoke all on function waitlist_swap_target(uuid, date, time, uuid) from public, anon, authenticated;

-- ═══ TRIED ON MADE-UP APPOINTMENTS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0108() returns text language plpgsql as $$
declare
  v_bal uuid; v_hassan uuid; v_kani uuid; v_d date := current_date + 60;
  v_new bookings; v_a bookings; v_b bookings; v_x bookings; v_entry uuid; v_t bookings; r record; v_n int; v_res text := '';
begin
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_hassan from staff where name like 'Hassan%' limit 1;
  select id into v_kani from staff where name like 'Kani%' limit 1;

  begin
    perform set_config('app.booking_notify', 'false', true);
    -- Two colours she already had, and the new one she has just booked.
    insert into bookings (service_id, staff_id, customer_name, customer_email, customer_phone, date, start_time, end_time, status, notes)
    values (v_bal, v_kani, 'Check 0108', 'kontroll@studioserena.no', '+4798765108', v_d + 3, '07:13', '11:13', 'confirmed', 'TEST BOOKING 0108') returning * into v_a;
    insert into bookings (service_id, staff_id, customer_name, customer_email, customer_phone, date, start_time, end_time, status, notes)
    values (v_bal, v_hassan, 'Check 0108', 'kontroll@studioserena.no', '+47 987 65 108', v_d + 20, '07:17', '11:17', 'confirmed', 'TEST BOOKING 0108') returning * into v_b;
    insert into bookings (service_id, staff_id, customer_name, customer_email, customer_phone, date, start_time, end_time, status, notes)
    values (v_bal, v_hassan, 'Check 0108', 'kontroll@studioserena.no', '+4798765108', v_d, '07:11', '11:11', 'confirmed', 'TEST BOOKING 0108') returning * into v_new;
    -- Someone else's.
    insert into bookings (service_id, staff_id, customer_name, customer_email, customer_phone, date, start_time, end_time, status, notes)
    values (v_bal, v_kani, 'Someone Else', 'annen@studioserena.no', '+4798765199', v_d + 5, '07:19', '11:19', 'confirmed', 'TEST BOOKING 0108') returning * into v_x;

    -- a: both of her other appointments are listed, not the new one, not the other person's.
    select count(*) into v_n from my_other_appointments(v_new.id, v_new.booking_ref);
    v_res := v_res || case when v_n = 2 then 'a:ok ' else 'a:no(' || v_n || ') ' end;
    -- b: a wrong reference shows nothing.
    select count(*) into v_n from my_other_appointments(v_new.id, 'wrong');
    v_res := v_res || case when v_n = 0 then 'b:ok ' else 'b:no ' end;
    -- c: she cancels the one with Hassan - it really is cancelled, with the time, no fee.
    select * into r from cancel_my_other_appointment(v_new.id, v_new.booking_ref, v_b.id);
    v_res := v_res || case when (select status from bookings where id = v_b.id) = 'cancelled'
                                and (select cancelled_at from bookings where id = v_b.id) is not null
                                and not r.late_cancellation
                                and (select status from bookings where id = v_a.id) = 'confirmed'
                           then 'c:ok ' else 'c:no ' end;
    -- d: someone else's appointment cannot be cancelled this way.
    begin
      perform cancel_my_other_appointment(v_new.id, v_new.booking_ref, v_x.id);
      v_res := v_res || 'd:no ';
    exception when others then v_res := v_res || 'd:ok '; end;
    -- e: cancelled from the owner area (status only): the time is recorded.
    update bookings set status = 'cancelled' where id = v_x.id;
    v_res := v_res || case when (select cancelled_at from bookings where id = v_x.id) is not null then 'e:ok ' else 'e:no ' end;
    -- f: waiting for Hassan, the panel offers her Hassan colour before the Kani one.
    update bookings set status = 'confirmed', cancelled_at = null where id = v_b.id;
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, consent_text, lang)
    values ('Check 0108', '+4798765108', 'kontroll@studioserena.no', v_bal, v_hassan, current_date, 'check', 'en') returning id into v_entry;
    v_t := waitlist_swap_target(v_entry, v_new.date, v_new.start_time, v_new.id);
    v_res := v_res || case when v_t.id = v_b.id then 'f:ok ' else 'f:no ' end;

    raise exception 'UNDO_0108_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0108_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  exists (select 1 from pg_trigger where tgname = 'booking_cancelled_at' and tgrelid = 'bookings'::regclass)
    and not exists (select 1 from bookings where status = 'cancelled' and cancelled_at is null)   as every_cancel_has_a_time,
  exists (select 1 from pg_proc where proname = 'cancel_my_other_appointment')                   as choose_and_cancel_ready,
  r = 'a:ok b:ok c:ok d:ok e:ok f:ok'                                                            as rules_tried_and_undone,
  r                                                                                              as details
from (select pg_temp.check_0108() as r) x;
