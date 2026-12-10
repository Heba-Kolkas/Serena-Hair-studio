-- 0106 - Booking an earlier time from the waiting list releases the old one
-- (10 December 2026, the salon: "when someone on the waiting list books, does
-- it cancel the before appointment? also fix any bugs like this").
--
--   * The "a time has opened" email already promised it: "If you already have
--     a booking with us and want to swap to this one, book it here and we
--     will release your old time." Nothing did. Whoever booked the earlier
--     time kept the later one too, so the salon held two appointments for one
--     person, and the later time was never offered to anyone else.
--   * Now each email's "Book this time" button carries a private code. With
--     it, the booking page shows her the appointment it replaces (day, time,
--     stylist) and, once she books, cancels that one for her - no fee, the
--     usual "cancelled" email, and the usual "remove it from Hano" alert. She
--     can tick "keep that one too" instead.
--   * Only her appointment for the SAME service that is LATER than the new
--     one is replaced, and only one. The code is in her email only, so nobody
--     else can cancel her appointment with it.
--   * In the panel, "Book" on the waiting list does the same: after saving,
--     the panel asks whether to cancel her later appointment for that service.
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show three "true"; the last one tries it on made-up appointments
-- and undoes them again.

create or replace function pg_temp.patch_fn(p_fn regprocedure, p_from text, p_to text)
returns void language plpgsql as $$
declare v_def text := pg_get_functiondef(p_fn);
begin
  if position(p_to in v_def) > 0 then return; end if;  -- already changed (a second run)
  if (length(v_def) - length(replace(v_def, p_from, ''))) / length(p_from) <> 1 then
    raise exception 'Expected the text exactly once in %: %', p_fn, p_from;
  end if;
  execute replace(v_def, p_from, p_to);
end; $$;

-- ═══ 1. WHICH APPOINTMENT A NEW ONE REPLACES ═══
-- Her next appointment for the same service after the given moment (same
-- phone number or same email), still to come and not cancelled.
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
   order by b.date, b.start_time
   limit 1;
$$;

-- The cancelling itself: no fee (it is a move), and the triggers send the
-- usual "cancelled" email and tell the salon to take it out of Hano.
create or replace function waitlist_release(p_booking_id uuid)
returns void language sql security definer set search_path = public as $$
  update bookings
     set status = 'cancelled', cancelled_at = now(), late_cancellation = false, cancellation_fee = null
   where id = p_booking_id and status in ('pending', 'confirmed');
$$;
revoke all on function waitlist_swap_target(uuid, date, time, uuid), waitlist_release(uuid) from public, anon, authenticated;

-- ═══ 2. THE EMAIL'S BUTTON CARRIES THE OFFER ═══
select pg_temp.patch_fn('enqueue_waitlist_opening(uuid, uuid, date, time)'::regprocedure,
  '''&date='' || to_char(p_date, ''YYYY-MM-DD''),',
  '''&date='' || to_char(p_date, ''YYYY-MM-DD'')
                       -- 0106: the private code that lets the booking page release her old time.
                       || coalesce(''&offer='' || (select o.id::text from waitlist_offers o
                                                  where o.entry_id = p_entry_id and o.staff_id = p_staff_id
                                                    and o.date = p_date and o.start_time = p_start
                                                  order by o.sent_at desc limit 1), ''''),');

-- ═══ 3. FOR THE BOOKING PAGE (with the code from her email only) ═══
-- What booking this offer would replace, to show her before she books.
create or replace function waitlist_offer_info(p_offer uuid)
returns table (offer_service_id uuid, swap_date date, swap_start time, swap_staff text, swap_service text)
language plpgsql stable security definer set search_path = public as $$
declare v_o waitlist_offers; v_b bookings;
begin
  select * into v_o from waitlist_offers where id = p_offer;
  if v_o.id is null then return; end if;
  v_b := waitlist_swap_target(v_o.entry_id, v_o.date, v_o.start_time);
  return query
    select w.service_id, v_b.date, v_b.start_time,
           (select st.name from staff st where st.id = v_b.staff_id),
           (select sv.name from services sv where sv.id = v_b.service_id)
      from waitlist_entries w where w.id = v_o.entry_id;
end; $$;

-- After she has booked: release the old one. The new booking must be hers
-- (same phone or email), for the same service, made in the last hour, and
-- confirmed - a request the salon still has to accept leaves the old one be.
create or replace function waitlist_swap(p_offer uuid, p_booking_id uuid, p_booking_ref text)
returns table (swapped boolean, old_date date, old_start time, note text)
language plpgsql security definer set search_path = public as $$
declare v_o waitlist_offers; v_w waitlist_entries; v_new bookings; v_old bookings;
begin
  select * into v_o from waitlist_offers where id = p_offer;
  if v_o.id is null then return query select false, null::date, null::time, 'unknown offer'::text; return; end if;
  select * into v_w from waitlist_entries where id = v_o.entry_id;

  select * into v_new from bookings b
   where b.id = p_booking_id and lower(b.booking_ref) = lower(trim(coalesce(p_booking_ref, '')))
     and b.created_at > now() - interval '1 hour'
     and b.service_id = v_w.service_id
     and (phone_key(b.customer_phone) = phone_key(v_w.customer_phone)
          or (coalesce(trim(v_w.customer_email), '') <> ''
              and lower(trim(b.customer_email)) = lower(trim(v_w.customer_email))));
  if v_new.id is null then return query select false, null::date, null::time, 'not this booking'::text; return; end if;
  if v_new.status <> 'confirmed' then return query select false, null::date, null::time, 'waiting for the salon'::text; return; end if;

  v_old := waitlist_swap_target(v_w.id, v_new.date, v_new.start_time, v_new.id);
  if v_old.id is null then return query select false, null::date, null::time, 'nothing to replace'::text; return; end if;

  perform waitlist_release(v_old.id);
  update waitlist_offers set booked_after = true where id = v_o.id;
  return query select true, v_old.date, v_old.start_time, null::text;
end; $$;

revoke all on function waitlist_offer_info(uuid), waitlist_swap(uuid, uuid, text) from public, authenticated;
grant execute on function waitlist_offer_info(uuid), waitlist_swap(uuid, uuid, text) to anon, service_role;

-- ═══ 4. FOR THE PANEL ═══
-- After "Book" on the waiting list: which appointment the new one replaces
-- (p_apply false), or cancel it (p_apply true).
create or replace function staff_waitlist_swap(p_pin text, p_entry_id uuid, p_new_booking_id uuid, p_apply boolean)
returns table (old_booking_id uuid, old_date date, old_start time, old_staff text, old_service text, cancelled boolean)
language plpgsql security definer set search_path = public as $$
declare v_new bookings; v_old bookings;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  select * into v_new from bookings where id = p_new_booking_id;
  if v_new.id is null then return; end if;
  v_old := waitlist_swap_target(p_entry_id, v_new.date, v_new.start_time, v_new.id);
  if v_old.id is null then return; end if;
  if coalesce(p_apply, false) then perform waitlist_release(v_old.id); end if;
  return query select v_old.id, v_old.date, v_old.start_time,
                      (select st.name from staff st where st.id = v_old.staff_id),
                      (select sv.name from services sv where sv.id = v_old.service_id),
                      coalesce(p_apply, false);
end; $$;
revoke all on function staff_waitlist_swap(text, uuid, uuid, boolean) from public, authenticated;
grant execute on function staff_waitlist_swap(text, uuid, uuid, boolean) to anon, service_role;

-- ═══ TRIED ON MADE-UP APPOINTMENTS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0106() returns text language plpgsql as $$
declare
  v_bal uuid; v_hassan uuid; v_day date; v_d1 date; v_d2 date; v_entry uuid; v_offer uuid;
  v_old bookings; v_new bookings; v_other bookings; r record; v_res text := '';
begin
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_hassan from staff where name like 'Hassan%' limit 1;

  -- Two weekdays about seven weeks ahead with nothing for Hassan.
  v_day := current_date + 45;
  while (v_d1 is null or v_d2 is null) and v_day < current_date + 120 loop
    if extract(isodow from v_day) < 6
       and not exists (select 1 from bookings b where b.staff_id = v_hassan and b.date = v_day and b.status <> 'cancelled')
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id = v_hassan or s.staff_id is null))
       and not (select closed from salon_day(v_day)) then
      if v_d1 is null then v_d1 := v_day; else v_d2 := v_day; end if;
    end if;
    v_day := v_day + 1;
  end loop;

  begin
    perform set_config('app.booking_notify', 'false', true);

    -- She has a colour on the later day and waits for something sooner.
    v_old := book_appointment_core(v_bal, v_hassan, v_d2, '11:00', 'Check 0106', 'kontroll@studioserena.no', '+4798765106', 'TEST BOOKING 0106', null, false, true, true);
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, latest_date, consent_text, lang)
    values ('Check 0106', '+4798765106', 'kontroll@studioserena.no', v_bal, v_hassan, current_date, v_d2 - 1, 'check', 'en')
    returning id into v_entry;
    -- The earlier day is offered to her, and the email's button carries the code.
    insert into waitlist_offers (entry_id, staff_id, date, start_time, batch) values (v_entry, v_hassan, v_d1, '11:00', 1)
    returning id into v_offer;
    perform enqueue_waitlist_opening(v_entry, v_hassan, v_d1, '11:00');
    v_res := v_res || case when exists (select 1 from message_outbox where message_key = 'waitlist_opening'
                                          and context->>'bookUrl' like '%&offer=' || v_offer::text)
                           then 'a:ok ' else 'a:no ' end;
    -- b: the page is shown her later appointment.
    select * into r from waitlist_offer_info(v_offer);
    v_res := v_res || case when r.swap_date = v_d2 and r.swap_start = '11:00' then 'b:ok ' else 'b:no ' end;

    -- c: she books the earlier time - her later one is released.
    v_new := book_appointment_core(v_bal, v_hassan, v_d1, '11:00', 'Check 0106', 'kontroll@studioserena.no', '+4798765106', 'TEST BOOKING 0106', null, false, true, true);
    select * into r from waitlist_swap(v_offer, v_new.id, v_new.booking_ref);
    v_res := v_res || case when r.swapped and (select status from bookings where id = v_old.id) = 'cancelled'
                                and (select status from bookings where id = v_new.id) = 'confirmed'
                                and not (select late_cancellation from bookings where id = v_old.id)
                           then 'c:ok ' else 'c:no ' end;
    -- d: a second try finds nothing more to cancel.
    select * into r from waitlist_swap(v_offer, v_new.id, v_new.booking_ref);
    v_res := v_res || case when not r.swapped then 'd:ok ' else 'd:no ' end;
    -- e: a booking that is not hers (other phone and email) releases nothing.
    v_other := book_appointment_core(v_bal, v_hassan, v_d2, '15:00', 'Someone Else', 'annen@studioserena.no', '+4798765199', 'TEST BOOKING 0106', null, true, false, true);
    select * into r from waitlist_swap(v_offer, v_other.id, v_other.booking_ref);
    v_res := v_res || case when not r.swapped then 'e:ok ' else 'e:no ' end;

    raise exception 'UNDO_0106_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0106_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%&offer=%' from pg_proc where proname = 'enqueue_waitlist_opening')                     as email_carries_the_code,
  exists (select 1 from pg_proc where proname = 'waitlist_swap') and exists (select 1 from pg_proc where proname = 'staff_waitlist_swap') as swap_ready,
  r = 'a:ok b:ok c:ok d:ok e:ok'                                                                                as rules_tried_and_undone,
  r                                                                                                             as details
from (select pg_temp.check_0106() as r) x;
