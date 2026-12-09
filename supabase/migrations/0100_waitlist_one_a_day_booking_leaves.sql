-- 0100 - Waiting list: one email a day, and booking takes you off (9 December
-- 2026, decided by the salon: "yes do both").
--
--   * At most ONE "a time has opened up" email per person in 24 hours, however
--     many appointments are cancelled. Somebody skipped for that reason keeps
--     her place; the time goes to the next person in line, and she can be
--     told about the next opening once the 24 hours are over.
--   * Booking an appointment (online or in the panel) takes the person off the
--     waiting list for THAT service. Only a booking that is confirmed counts
--     (one waiting for the salon to confirm does not, until it is confirmed);
--     test bookings never do.
--     Whoever books AND asks to hear about an earlier time ("Want it sooner?"
--     or "book a time as well" on the website) is put back on straight after
--     booking by the website, for the days before her appointment only.
--   * Nothing else changes: same rounds (3 people, 2 hours apart, 5 rounds),
--     same "leave the list" link in every email.
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show three "true"; the last one tries the rules on made-up entries
-- and appointments and undoes them again.

-- ═══ 1. ONE EMAIL A DAY ═══
create or replace function waitlist_sweep()
returns integer language plpgsql security definer set search_path = public as $$
declare
  o record; c record; v_prog record; v_batch int; v_sent int; v_total int := 0;
  v_now timestamp := now() at time zone 'Europe/Oslo';
begin
  if not exists (select 1 from waitlist_entries where active) then return 0; end if;
  for o in
    select distinct on (b.staff_id, b.date, b.start_time) b.staff_id, b.date, b.start_time, b.end_time
      from bookings b
     where b.status = 'cancelled' and not coalesce(b.is_test, false)
       and b.cancelled_at > now() - interval '14 days'
       and b.date + b.start_time > v_now + interval '3 hours'
       and extract(isodow from b.date) < 6
     order by b.staff_id, b.date, b.start_time
  loop
    select * into v_prog from waitlist_slot_progress(o.staff_id, o.date, o.start_time);
    continue when coalesce(v_prog.batches, 0) >= 5;
    continue when coalesce(v_prog.batches, 0) > 0 and coalesce(v_prog.minutes_since, 0) < 120;
    v_batch := coalesce(v_prog.batches, 0) + 1;
    v_sent := 0;
    for c in
      select * from waitlist_candidates(o.staff_id, o.date, o.start_time,
                                        (extract(epoch from (o.end_time - o.start_time)) / 60)::int, 25)
    loop
      exit when v_sent >= 3;
      continue when coalesce(trim(c.customer_email), '') = '';
      -- One email a day per person (0100), counted across all her entries.
      continue when waitlist_emailed_lately(c.customer_phone, c.customer_email);
      continue when not waitlist_slot_fits(c.service_id, o.staff_id, o.date, o.start_time);
      if record_waitlist_offer(c.entry_id, o.staff_id, o.date, o.start_time, v_batch) then
        perform enqueue_waitlist_opening(c.entry_id, o.staff_id, o.date, o.start_time);
        v_sent := v_sent + 1;
        v_total := v_total + 1;
      end if;
    end loop;
  end loop;
  return v_total;
end; $$;

-- Whether this person (same phone, or same email) was sent an opening in the
-- last 24 hours.
create or replace function waitlist_emailed_lately(p_phone text, p_email text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from waitlist_offers o join waitlist_entries w on w.id = o.entry_id
     where o.sent_at > now() - interval '24 hours'
       and (phone_key(w.customer_phone) = phone_key(p_phone)
            or (coalesce(trim(p_email), '') <> '' and lower(trim(w.customer_email)) = lower(trim(p_email)))));
$$;

revoke all on function waitlist_sweep(), waitlist_emailed_lately(text, text) from public, anon, authenticated;

-- ═══ 2. BOOKING TAKES YOU OFF THE LIST ═══
create or replace function tg_booking_leaves_waitlist()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.is_test, false) then return new; end if;
  if new.status not in ('confirmed', 'arrived') then return new; end if;
  if tg_op = 'UPDATE' and old.status in ('confirmed', 'arrived') then return new; end if;
  update waitlist_entries
     set active = false, removed_at = now(), removed_reason = 'booked an appointment'
   where active and service_id = new.service_id
     and (phone_key(customer_phone) = phone_key(new.customer_phone)
          or (coalesce(trim(new.customer_email), '') <> ''
              and lower(trim(customer_email)) = lower(trim(new.customer_email))));
  return new;
end; $$;

drop trigger if exists booking_leaves_waitlist on bookings;
create trigger booking_leaves_waitlist
  after insert or update of status on bookings
  for each row execute function tg_booking_leaves_waitlist();

-- ═══ TRIED ON MADE-UP ENTRIES AND APPOINTMENTS, AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0100() returns text language plpgsql as $$
declare
  v_bal uuid; v_toner uuid; v_hassan uuid; v_day date; v_d date; v_e1 uuid; v_e2 uuid; v_e3 uuid; v_res text := '';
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
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, consent_text, lang)
    values ('Check 0100', '+4798765100', 'kontroll@studioserena.no', v_bal, null, current_date, 'check', 'en') returning id into v_e1;
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, consent_text, lang)
    values ('Check 0100', '+4798765100', 'kontroll@studioserena.no', v_toner, null, current_date, 'check', 'en') returning id into v_e2;

    -- a: nobody emailed yet - not "lately".
    v_res := v_res || case when not waitlist_emailed_lately('+4798765100', 'kontroll@studioserena.no') then 'a:ok ' else 'a:no ' end;
    -- b: one opening sent for her Toner entry - now she counts as emailed,
    --    for her Balayage entry too.
    insert into waitlist_offers (entry_id, staff_id, date, start_time, batch) values (v_e2, v_hassan, v_d, '13:00', 1);
    v_res := v_res || case when waitlist_emailed_lately('+47 987 65 100', null) then 'b:ok ' else 'b:no ' end;
    -- c: 25 hours later she can be told again.
    update waitlist_offers set sent_at = now() - interval '25 hours' where entry_id = v_e2;
    v_res := v_res || case when not waitlist_emailed_lately('+4798765100', 'kontroll@studioserena.no') then 'c:ok ' else 'c:no ' end;

    -- d: she books Balayage - the Balayage entry closes, the Toner one stays.
    perform book_appointment_core(v_bal, v_hassan, v_d, '11:00', 'Check 0100', 'kontroll@studioserena.no', '+4798765100',
                                  'TEST BOOKING 0100', null, true, false, true);
    v_res := v_res || case when not (select active from waitlist_entries where id = v_e1)
                            and (select active from waitlist_entries where id = v_e2) then 'd:ok ' else 'd:no ' end;
    -- e: joining again after booking ("Want it sooner?") works and stays on.
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, latest_date, consent_text, lang)
    values ('Check 0100', '+4798765100', 'kontroll@studioserena.no', v_bal, v_hassan, current_date, v_d - 1, 'check', 'en') returning id into v_e3;
    v_res := v_res || case when (select active from waitlist_entries where id = v_e3) then 'e:ok ' else 'e:no ' end;

    raise exception 'UNDO_0100_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0100_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%waitlist_emailed_lately%' from pg_proc where proname = 'waitlist_sweep')            as one_email_a_day,
  exists (select 1 from pg_trigger where tgname = 'booking_leaves_waitlist' and tgrelid = 'bookings'::regclass) as booking_takes_off_list,
  r = 'a:ok b:ok c:ok d:ok e:ok'                                                                              as rules_tried_and_undone,
  r                                                                                                           as details
from (select pg_temp.check_0100() as r) x;
