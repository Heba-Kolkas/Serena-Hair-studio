-- 0109 - Waiting list check-up (10 December 2026, the salon: "the procedure of
-- the waiting list and the people who signed up for it and the people who
-- already have booked for it. Make sure there is no bug.")
--
-- Gone through end to end - joining, the check every 10 minutes, the emails,
-- booking from one, leaving the list - against the live data (7 people waiting,
-- 6 opening emails, all sent). What was found and is fixed here:
--
--   1. Book and wait, for a request the salon confirms by hand: she books, ticks
--      "want it sooner" and is put on the list - but the moment the salon
--      accepted her request, booking "took her off the list" again. Now a
--      booking only takes her off entries she made BEFORE that booking.
--   2. Moving an appointment in the panel (Edit, or Reschedule in the owner
--      area) frees its old time, but the waiting list only ever heard about
--      cancellations. Now a moved appointment's old time is offered too.
--   3. "Already booked for this, so a later time is no use to her" matched on
--      her phone number only. Now her email counts as well, and a request
--      whose hold has run out, or a test booking, does not.
--   4. A short appointment cancelled (a cut, say) was only ever offered to
--      people waiting for something as short or shorter, even when the time
--      after it was free for a colour. Now longer services are tried as well -
--      still only if a client could book it online right then (the same check
--      as before), and the ones that fit inside the gap still come first.
--   5. Joining the list with a last day before the first day is refused.
--
-- Not changed (as decided before): at most one opening email per person a day
-- (0100); up to 3 people per opening, the next 3 two hours later, 5 rounds;
-- weekdays only, more than 3 hours ahead.
--
-- Safe to run more than once. Creates one small table. The check at the bottom
-- should show "true" twice; the last one tries it on made-up appointments (at
-- odd times like 07:23) and undoes them again.

-- ═══ 1. BOOKING TAKES HER OFF ONLY WHAT SHE JOINED BEFORE ═══
create or replace function tg_booking_leaves_waitlist()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.is_test, false) then return new; end if;
  if new.status not in ('confirmed', 'arrived') then return new; end if;
  if tg_op = 'UPDATE' and old.status in ('confirmed', 'arrived') then return new; end if;
  update waitlist_entries
     set active = false, removed_at = now(), removed_reason = 'booked an appointment'
   where active and service_id = new.service_id
     -- Joined after this booking was made (book and wait): she wants an
     -- earlier time than it, so the salon accepting it changes nothing.
     and created_at <= new.created_at
     and (phone_key(customer_phone) = phone_key(new.customer_phone)
          or (coalesce(trim(new.customer_email), '') <> ''
              and lower(trim(customer_email)) = lower(trim(new.customer_email))));
  return new;
end; $$;

-- ═══ 2. A MOVED APPOINTMENT'S OLD TIME IS AN OPENING TOO ═══
create table if not exists waitlist_freed_times (
  id bigint generated always as identity primary key,
  staff_id uuid not null,
  date date not null,
  start_time time not null,
  end_time time not null,
  freed_at timestamptz not null default now()
);
alter table waitlist_freed_times enable row level security;
revoke all on waitlist_freed_times from anon, authenticated;

create or replace function tg_booking_moved_frees_time()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(old.is_test, false) or old.staff_id is null then return new; end if;
  if old.status not in ('pending', 'confirmed') or new.status = 'cancelled' then return new; end if;
  if (old.staff_id, old.date, old.start_time) is not distinct from (new.staff_id, new.date, new.start_time) then
    return new;
  end if;
  insert into waitlist_freed_times (staff_id, date, start_time, end_time)
  values (old.staff_id, old.date, old.start_time, old.end_time);
  return new;
end; $$;
drop trigger if exists booking_moved_frees_time on bookings;
create trigger booking_moved_frees_time after update of date, start_time, staff_id on bookings
  for each row execute function tg_booking_moved_frees_time();

-- The check every 10 minutes: cancelled times and moved-away times.
create or replace function waitlist_sweep()
returns integer language plpgsql security definer set search_path = public as $$
declare
  o record; c record; v_prog record; v_batch int; v_sent int; v_total int := 0;
  v_now timestamp := now() at time zone 'Europe/Oslo';
begin
  delete from waitlist_freed_times where freed_at < now() - interval '30 days';
  if not exists (select 1 from waitlist_entries where active) then return 0; end if;
  for o in
    select distinct on (s.staff_id, s.date, s.start_time) s.staff_id, s.date, s.start_time, s.end_time
      from (
        select b.staff_id, b.date, b.start_time, b.end_time
          from bookings b
         where b.status = 'cancelled' and not coalesce(b.is_test, false)
           and b.cancelled_at > now() - interval '14 days'
        union all
        select f.staff_id, f.date, f.start_time, f.end_time
          from waitlist_freed_times f
         where f.freed_at > now() - interval '14 days'
      ) s
     where s.date + s.start_time > v_now + interval '3 hours'
       and extract(isodow from s.date) < 6
     order by s.staff_id, s.date, s.start_time, (s.end_time - s.start_time) desc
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
      -- Could a client book this service at this time online right now?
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

-- ═══ 3 + 4. WHO IS TOLD ABOUT AN OPENING ═══
create or replace function waitlist_candidates(p_staff_id uuid, p_date date, p_start_time time, p_minutes integer, p_batch_size integer default 3)
returns table (entry_id uuid, customer_name text, customer_phone text, customer_email text, consent_sms boolean,
               lang text, unsubscribe_token text, service_id uuid, service_name text, service_minutes integer,
               fills_minutes integer, days_waiting integer)
language plpgsql security definer set search_path = public as $$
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
     -- Her stylist, or she does not mind.
     and (w.staff_id is null or w.staff_id = p_staff_id)
     and exists (select 1 from staff_services ss where ss.staff_id = p_staff_id and ss.service_id = w.service_id)
     -- Inside the window she asked for.
     and p_date >= w.earliest_date
     and (w.latest_date is null or p_date <= w.latest_date)
     -- Not already told about this exact time.
     and not exists (
       select 1 from waitlist_offers o
        where o.entry_id = w.id and o.staff_id = p_staff_id
          and o.date = p_date and o.start_time = p_start_time)
     -- Booked and waiting (0098): with this service already booked on that day
     -- or before it, a time on that day or later is no use to her. Matched on
     -- her phone OR her email; a request whose hold ran out does not count.
     and not exists (
       select 1 from bookings b
        where b.service_id = w.service_id
          and b.status in ('confirmed', 'arrived', 'pending')
          and (b.status <> 'pending' or b.hold_expires_at is null or b.hold_expires_at > now())
          and not coalesce(b.is_test, false)
          and b.date >= (now() at time zone 'Europe/Oslo')::date
          and b.date <= p_date
          and (phone_key(b.customer_phone) = phone_key(w.customer_phone)
               or (coalesce(trim(w.customer_email), '') <> ''
                   and lower(trim(b.customer_email)) = lower(trim(w.customer_email)))))
   -- What fits inside the freed time first, filling the most of it; then
   -- longer services (the sweep checks the time after is free); then whoever
   -- has waited longest.
   order by (sv.duration_minutes <= p_minutes) desc, least(sv.duration_minutes, p_minutes) desc, w.created_at
   limit p_batch_size;
end; $$;

-- ═══ 5. A LAST DAY BEFORE THE FIRST IS REFUSED ═══
create or replace function join_waitlist(p_name text, p_phone text, p_email text, p_service_id uuid, p_staff_id uuid,
  p_earliest date, p_latest date, p_consent_text text, p_consent_sms boolean, p_lang text default 'no', p_notes text default null)
returns text language plpgsql security definer set search_path = public as $$
declare v_token text; v_id uuid;
begin
  if coalesce(trim(p_name), '') = '' then raise exception 'Please tell us your name'; end if;
  if coalesce(trim(p_phone), '') = '' then raise exception 'Please give us a phone number'; end if;
  if coalesce(trim(p_consent_text), '') = '' then
    raise exception 'Consent wording is required';
  end if;
  if not exists (select 1 from services where id = p_service_id and active) then
    raise exception 'Unknown service';
  end if;
  if p_latest is not null and p_latest < coalesce(p_earliest, (now() at time zone 'Europe/Oslo')::date) then
    raise exception 'The last day is before the first';
  end if;

  update waitlist_entries set active = false, removed_at = now(),
         removed_reason = 'replaced by a newer request'
  where phone_key(customer_phone) = phone_key(p_phone) and service_id = p_service_id and active;

  insert into waitlist_entries (
    customer_name, customer_phone, customer_email, service_id, staff_id,
    earliest_date, latest_date, notes, consent_text, consent_sms, lang
  ) values (
    trim(p_name), trim(p_phone), nullif(trim(coalesce(p_email, '')), ''),
    p_service_id, p_staff_id,
    coalesce(p_earliest, (now() at time zone 'Europe/Oslo')::date), p_latest,
    nullif(trim(coalesce(p_notes, '')), ''),
    trim(p_consent_text), coalesce(p_consent_sms, false),
    case when p_lang = 'en' then 'en' else 'no' end
  ) returning id, unsubscribe_token into v_id, v_token;

  perform enqueue_waitlist_message(v_id, 'waitlist_joined');

  return v_token;
end; $$;

-- ═══ TRIED ON MADE-UP APPOINTMENTS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0109() returns text language plpgsql as $$
declare
  v_bal uuid; v_cut uuid; v_hassan uuid; v_d date := current_date + 70;
  v_b bookings; v_c bookings; v_after uuid; v_before uuid; v_wc uuid; v_n int; v_res text := '';
begin
  select id into v_bal from services where name = 'Balayage / Highlights';
  select ss.service_id into v_cut from staff_services ss join services sv on sv.id = ss.service_id
   join staff st on st.id = ss.staff_id
   where st.name like 'Hassan%' and sv.active and sv.duration_minutes <= 60 and sv.name not ilike '%consult%'
   order by sv.duration_minutes desc limit 1;
  select id into v_hassan from staff where name like 'Hassan%' limit 1;

  begin
    perform set_config('app.booking_notify', 'false', true);
    -- A request waiting for the salon, and two waiting-list entries for the
    -- same thing: one from before she booked, one from after (book and wait).
    insert into bookings (service_id, staff_id, customer_name, customer_email, customer_phone, date, start_time, end_time, status, notes)
    values (v_bal, v_hassan, 'Check 0109', 'kontroll@studioserena.no', '+4798765109', v_d, '07:23', '11:23', 'pending', 'CHECK 0109')
    returning * into v_b;
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, consent_text, lang, created_at)
    values ('Check 0109', '+4798765109', 'kontroll@studioserena.no', v_bal, v_hassan, current_date, 'check', 'en', now() - interval '1 day')
    returning id into v_before;
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, latest_date, consent_text, lang, created_at)
    values ('Check 0109', '+4798765109', 'kontroll@studioserena.no', v_bal, v_hassan, current_date, v_d - 1, 'check', 'en', now() + interval '1 minute')
    returning id into v_after;

    -- a: the salon accepts the request: the older entry goes, book-and-wait stays.
    update bookings set status = 'confirmed' where id = v_b.id;
    v_res := v_res || case when (select active from waitlist_entries where id = v_after)
                                and not (select active from waitlist_entries where id = v_before)
                           then 'a:ok ' else 'a:no ' end;

    -- b: moving it frees the old time for the waiting list; a status change alone does not.
    select count(*) into v_n from waitlist_freed_times;
    update bookings set date = v_d + 1 where id = v_b.id;
    v_res := v_res || case when exists (select 1 from waitlist_freed_times
                                         where staff_id = v_hassan and date = v_d and start_time = '07:23' and end_time = '11:23')
                                and (select count(*) from waitlist_freed_times) = v_n + 1
                           then 'b:ok ' else 'b:no ' end;
    update bookings set status = 'arrived' where id = v_b.id;
    v_res := v_res || case when (select count(*) from waitlist_freed_times) = v_n + 1 then '' else 'b2:no ' end;
    update bookings set status = 'confirmed' where id = v_b.id;

    -- c: booked with the same email but another phone: a later time is not offered, an earlier one is.
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, consent_text, lang, created_at)
    values ('Check 0109 B', '+4798765119', 'annen@studioserena.no', v_cut, null, current_date, 'check', 'en', now() - interval '1 day')
    returning id into v_wc;
    insert into bookings (service_id, staff_id, customer_name, customer_email, customer_phone, date, start_time, end_time, status, notes)
    values (v_cut, v_hassan, 'Check 0109 B', 'annen@studioserena.no', '+4798765129', v_d + 2, '07:41', '08:41', 'confirmed', 'CHECK 0109')
    returning * into v_c;
    -- (booking it took her off the list, as it should; put her back to test the matching)
    update waitlist_entries set active = true where id = v_wc;
    v_res := v_res || case when not exists (select 1 from waitlist_candidates(v_hassan, v_d + 5, '07:29', 60, 25) x where x.entry_id = v_wc)
                                and exists (select 1 from waitlist_candidates(v_hassan, v_d + 1, '07:29', 60, 25) x where x.entry_id = v_wc)
                           then 'c:ok ' else 'c:no ' end;

    -- d: a short cancelled time is now tried for a longer service as well, after the ones that fit inside it.
    v_res := v_res || case when exists (select 1 from waitlist_candidates(v_hassan, v_d - 1, '07:31', 60, 25) x where x.entry_id = v_after)
                           then 'd:ok ' else 'd:no ' end;

    -- e: a last day before the first is refused.
    begin
      perform join_waitlist('Check 0109', '+4798765109', 'kontroll@studioserena.no', v_bal, null,
                            v_d, v_d - 3, 'check', false, 'en', null);
      v_res := v_res || 'e:no ';
    exception when others then
      v_res := v_res || case when sqlerrm like 'The last day%' then 'e:ok ' else 'e:no(' || sqlerrm || ') ' end;
    end;

    raise exception 'UNDO_0109_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0109_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  exists (select 1 from pg_trigger where tgname = 'booking_moved_frees_time' and tgrelid = 'bookings'::regclass)
    and position('waitlist_freed_times' in pg_get_functiondef('waitlist_sweep'::regproc)) > 0   as moved_times_reach_the_list,
  r = 'a:ok b:ok c:ok d:ok e:ok'                                                              as rules_tried_and_undone,
  r                                                                                           as details
from (select pg_temp.check_0109() as r) x;
