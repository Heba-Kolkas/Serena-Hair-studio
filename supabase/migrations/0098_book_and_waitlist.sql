-- 0098 - A client can book a time AND stay on the waiting list (9 December
-- 2026, asked by the salon: "make sure they can book and join the list too").
--
--   * Until now the waiting list skipped anyone with ANY appointment within
--     seven days of the time that came free. So a client who booked the 24th
--     and waited for something earlier never heard about the 20th.
--     Now: someone who already has THIS service booked is told only about an
--     EARLIER time for it (a later time or the same day is no use to her).
--     An appointment for another service does not stop her hearing.
--   * Swapping needs nothing new: the email's "Book this time" goes to the
--     booking page, which sees her other appointment and offers to help her
--     cancel it. Nothing is cancelled for her.
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show two "true"; the second one tries the rules on made-up
-- appointments and undoes them again.

create or replace function waitlist_candidates(
  p_staff_id uuid, p_date date, p_start_time time, p_minutes int,
  p_batch_size int default 3
) returns table (
  entry_id uuid,
  customer_name text,
  customer_phone text,
  customer_email text,
  consent_sms boolean,
  lang text,
  unsubscribe_token text,
  service_id uuid,
  service_name text,
  service_minutes int,
  fills_minutes int,
  days_waiting int
) language plpgsql security definer set search_path = public as $$
begin
  return query
  select w.id, w.customer_name, w.customer_phone, w.customer_email,
         w.consent_sms, w.lang, w.unsubscribe_token,
         sv.id, sv.name, sv.duration_minutes,
         least(sv.duration_minutes, p_minutes),
         (((now() at time zone 'Europe/Oslo')::date - w.created_at::date))::int
  from waitlist_entries w
  join services sv on sv.id = w.service_id
  where w.active
    -- It has to actually fit.
    and sv.duration_minutes <= p_minutes
    -- Her stylist, or she does not mind.
    and (w.staff_id is null or w.staff_id = p_staff_id)
    and exists (
      select 1 from staff_services ss
      where ss.staff_id = p_staff_id and ss.service_id = w.service_id
    )
    -- Inside the window she asked for.
    and p_date >= w.earliest_date
    and (w.latest_date is null or p_date <= w.latest_date)
    -- Not already told about this exact slot.
    and not exists (
      select 1 from waitlist_offers o
      where o.entry_id = w.id and o.staff_id = p_staff_id
        and o.date = p_date and o.start_time = p_start_time
    )
    -- Booked and waiting (0098): with this service already booked on that
    -- day or before it, a time on that day or later is no use to her. Only
    -- an earlier one is.
    and not exists (
      select 1 from bookings b
      where phone_key(b.customer_phone) = phone_key(w.customer_phone)
        and b.service_id = w.service_id
        and b.status in ('confirmed', 'arrived', 'pending')
        and b.date >= (now() at time zone 'Europe/Oslo')::date
        and b.date <= p_date
    )
  -- Fills the most of the gap first, then whoever has waited longest.
  order by least(sv.duration_minutes, p_minutes) desc, w.created_at
  limit p_batch_size;
end; $$;

-- Stays closed to the website, as before (0063): it returns contact details.
revoke all on function waitlist_candidates(uuid, date, time, int, int) from public, anon, authenticated;

-- ═══ TRIED ON MADE-UP APPOINTMENTS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0098() returns text language plpgsql as $$
declare
  v_bal uuid; v_toner uuid; v_hassan uuid; v_day date; v_d date; v_entry uuid; v_entry2 uuid; v_res text := '';
begin
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_toner from services where name = 'Toner';
  select id into v_hassan from staff where name like 'Hassan%' limit 1;

  -- A Wednesday about two months ahead with nothing for Hassan.
  v_day := current_date + 55;
  while v_d is null and v_day < current_date + 100 loop
    if extract(isodow from v_day) = 3
       and not exists (select 1 from bookings b where b.staff_id = v_hassan and b.date = v_day and b.status <> 'cancelled')
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id = v_hassan or s.staff_id is null))
       and not (select closed from salon_day(v_day)) then
      v_d := v_day;
    end if;
    v_day := v_day + 1;
  end loop;

  begin
    perform set_config('app.booking_notify', 'false', true);
    -- She has Balayage booked on that Wednesday, and waits for something earlier.
    perform book_appointment_core(v_bal, v_hassan, v_d, '11:00', 'Check 0098', 'kontroll@studioserena.no', '+4798765098',
                                  'TEST BOOKING 0098', null, true, false, true);
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, consent_text, lang)
    values ('Check 0098', '+4798765098', 'kontroll@studioserena.no', v_bal, null, current_date, 'check', 'en')
    returning id into v_entry;
    -- And Toner as well, which she has not booked.
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, consent_text, lang)
    values ('Check 0098', '+4798765098', 'kontroll@studioserena.no', v_toner, null, current_date, 'check', 'en')
    returning id into v_entry2;

    -- a: three days earlier - told (the old seven-day rule did not).
    v_res := v_res || case when exists (select 1 from waitlist_candidates(v_hassan, v_d - 3, '11:00', 240, 500) c where c.entry_id = v_entry) then 'a:ok ' else 'a:no ' end;
    -- b: three days later - not told.
    v_res := v_res || case when exists (select 1 from waitlist_candidates(v_hassan, v_d + 3, '11:00', 240, 500) c where c.entry_id = v_entry) then 'b:ok ' else 'b:no ' end;
    -- c: the same day - not told.
    v_res := v_res || case when exists (select 1 from waitlist_candidates(v_hassan, v_d, '15:00', 240, 500) c where c.entry_id = v_entry) then 'c:ok ' else 'c:no ' end;
    -- d: Toner on the day after her Balayage - told (another service).
    v_res := v_res || case when exists (select 1 from waitlist_candidates(v_hassan, v_d + 1, '13:00', 60, 500) c where c.entry_id = v_entry2) then 'd:ok ' else 'd:no ' end;

    raise exception 'UNDO_0098_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0098_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%b.date <= p_date%' and prosrc not like '%abs(b.date - p_date) <= 7%'
     from pg_proc where proname = 'waitlist_candidates')                        as booked_clients_still_told,
  r = 'a:ok b:no c:no d:ok'                                                  as rules_tried_and_undone,
  r                                                                               as details
from (select pg_temp.check_0098() as r) x;
