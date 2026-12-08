-- 0091 - Manual bookings at any time, Kani's colour times per day, the
-- waiting list working end to end, and "online or salon" on every
-- appointment (8 December 2026, asked by the salon).
--
-- 1. BOOKED ONLINE OR BY THE SALON
--    get_staff_schedule also says whether the client booked online (she
--    accepted the terms on the booking page) and when it was booked.
--
-- 2. MANUAL BOOKINGS IGNORE THE RULES
--    staff_book_manual: a booking typed into the panel is saved at any day and
--    time, for any length - no fixed colour times, opening hours, weekends or
--    day rules. Only an overlap with the same stylist (or blocked time) is
--    reported first ("OVERLAP: ..."), and the panel saves it anyway once staff
--    confirm (p_force).
--
-- 3. KANI'S COLOUR TIMES
--    Her four-hour colours online: "11-15" (11:00 and 15:00, as before),
--    "12-16" (12:00 and 16:00) or "either" (all four until one is booked; then
--    only its partner, 11 <-> 15 and 12 <-> 16). Set per weekday, and any single
--    date can be changed (colour_pattern_weekday / colour_pattern_date). On a
--    12-16 or Either day her shorter appointments may go anywhere that still
--    leaves a colour start free. Stylists without a pattern (Hassan) are
--    unchanged.
--    "11:00 before a 12:00 colour" (early_hour, per weekday and per date, off
--    unless she turns it on): when the morning colour is at 12:00, the website
--    offers a short appointment before 12:00 only if it is on and the
--    appointment is finished by 12:00.
--
-- 4. THE WAITING LIST
--    The panel lists, adds and removes people. When an appointment is
--    cancelled, waitlist_sweep (every 10 minutes) emails the 3 best matches who
--    could book that exact time online; two hours later the next 3 while it is
--    still free (at most 5 rounds). Whoever books first gets it.
--
-- Safe to run once. The check at the bottom should show six "true"; the last
-- one runs the new rules against made-up bookings and undoes them again.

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

-- ═══ 1. BOOKED ONLINE OR BY THE SALON ═══
drop function if exists get_staff_schedule(text, date, date, uuid);
create function get_staff_schedule(p_pin text, p_date_from date, p_date_to date, p_staff_id uuid default null)
returns table (
  id uuid, date date, start_time time, end_time time, status booking_status,
  customer_name text, customer_phone text, notes text, service_name text, service_color text,
  staff_id uuid, staff_name text, addons text, expected_total numeric, expected_total_is_estimate boolean,
  amount_charged numeric, rejected_at timestamptz, service_id uuid, customer_email text, booking_ref text,
  booked_online boolean, booked_at timestamptz
) language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
    select b.id, b.date, b.start_time, b.end_time, b.status,
           b.customer_name, b.customer_phone, b.notes,
           s.name, s.color, st.id, st.name,
           booking_addons_label(b.id), b.expected_total, b.expected_total_is_estimate,
           b.amount_charged, b.rejected_at, b.service_id, b.customer_email,
           b.booking_ref,
           -- Only the booking page records the accepted terms.
           b.terms_version is not null, b.created_at
    from bookings b
    join services s on s.id = b.service_id
    join staff st on st.id = b.staff_id
    where b.date between p_date_from and p_date_to
      and b.status not in ('cancelled', 'pending')
    order by b.date, b.start_time;
end; $$;
revoke all on function get_staff_schedule(text, date, date, uuid) from public;
grant execute on function get_staff_schedule(text, date, date, uuid) to anon, authenticated, service_role;

-- ═══ 2. MANUAL BOOKINGS IGNORE THE RULES ═══
create or replace function staff_book_manual(
  p_pin text, p_service_id uuid, p_staff_id uuid, p_date date, p_start time, p_end time,
  p_customer_name text, p_customer_email text, p_customer_phone text,
  p_notes text default null, p_addon_ids uuid[] default null,
  p_confirmation boolean default true, p_reminder boolean default true,
  p_force boolean default false
) returns bookings
language plpgsql security definer set search_path = public as $$
declare
  v_svc services; v_b bookings; v_clash text;
  v_expected numeric := 0; v_estimate boolean := false;
  v_addon_total numeric; v_addon_from boolean; v_pending boolean;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if coalesce(trim(p_customer_name), '') = '' then raise exception 'A name is required'; end if;
  if p_date is null or p_start is null or p_end is null then
    raise exception 'Give the day, the start and the end';
  end if;
  if p_end <= p_start then raise exception 'The end has to be after the start'; end if;

  select * into v_svc from services where id = p_service_id;
  if v_svc.id is null then raise exception 'Unknown service'; end if;
  if not exists (select 1 from staff where id = p_staff_id) then raise exception 'Unknown stylist'; end if;
  -- What the add-ons are is data, not a rule: they have to belong to the service.
  if p_addon_ids is not null and exists (
    select 1 from unnest(p_addon_ids) sel(id)
    where not exists (select 1 from service_addons sa where sa.service_id = p_service_id and sa.addon_id = sel.id)
  ) then
    raise exception 'One of the selected add-ons is not available for this service';
  end if;

  perform pg_advisory_xact_lock(hashtext(p_staff_id::text || p_date::text));

  -- The one thing said first: the same stylist is already busy then.
  -- Consultations sit inside other appointments by design, so they never count.
  if not coalesce(p_force, false) and v_svc.category is distinct from 'Consultation' then
    select string_agg(x, '; ' order by t) into v_clash from (
      select b.start_time t, to_char(b.start_time, 'HH24:MI') || '-' || to_char(b.end_time, 'HH24:MI') || ' ' || b.customer_name x
        from bookings b join services s on s.id = b.service_id
       where b.staff_id = p_staff_id and b.date = p_date and b.status <> 'cancelled'
         and (b.status <> 'pending' or b.hold_expires_at is null or b.hold_expires_at > now())
         and s.category is distinct from 'Consultation'
         and b.start_time < p_end and b.end_time > p_start
      union all
      select s.start_time, to_char(s.start_time, 'HH24:MI') || '-' || to_char(s.end_time, 'HH24:MI') || ' blocked'
             || coalesce(' (' || nullif(trim(s.reason), '') || ')', '')
        from blocked_slots s
       where s.date = p_date and (s.staff_id = p_staff_id or s.staff_id is null)
         and s.start_time < p_end and s.end_time > p_start
    ) c;
    if v_clash is not null then raise exception 'OVERLAP: %', v_clash; end if;
  end if;

  -- The expected total, worked out the same way as an online booking.
  if coalesce(v_svc.price_on_consultation, false) then
    v_estimate := true;
  else
    v_expected := coalesce(v_svc.price_from, 0);
    v_estimate := v_svc.price_to is not null;
  end if;
  select coalesce(sum(a.price), 0), coalesce(bool_or(a.price_is_from), false)
    into v_addon_total, v_addon_from
    from addons a join service_addons sa on sa.addon_id = a.id and sa.service_id = p_service_id
   where p_addon_ids is not null and a.id = any(p_addon_ids);
  v_expected := v_expected + coalesce(v_addon_total, 0);
  v_estimate := v_estimate or coalesce(v_addon_from, false);

  v_pending := coalesce(v_svc.requires_confirmation, false) or exists (
    select 1 from addons a where p_addon_ids is not null and a.id = any(p_addon_ids) and a.requires_confirmation);

  -- Read by tg_booking_enqueue_on_insert, for this transaction only.
  perform set_config('app.booking_notify', coalesce(p_confirmation, true)::text, true);
  perform set_config('app.booking_remind', coalesce(p_reminder, true)::text, true);

  insert into bookings (
    service_id, staff_id, customer_name, customer_email, customer_phone,
    date, start_time, end_time, notes, expected_total, expected_total_is_estimate, status, send_reminder
  ) values (
    p_service_id, p_staff_id, trim(p_customer_name),
    nullif(trim(coalesce(p_customer_email, '')), ''), nullif(trim(coalesce(p_customer_phone, '')), ''),
    p_date, p_start, p_end, nullif(trim(coalesce(p_notes, '')), ''), v_expected, v_estimate,
    case when v_pending then 'pending'::booking_status else 'confirmed'::booking_status end,
    coalesce(p_reminder, true)
  ) returning * into v_b;

  if v_b.status = 'pending' then
    update bookings set hold_expires_at = now() + interval '2 days' where id = v_b.id returning * into v_b;
  end if;

  if p_addon_ids is not null and coalesce(array_length(p_addon_ids, 1), 0) > 0 then
    insert into booking_addons (booking_id, addon_id, name_at_booking, price_at_booking, price_is_from)
    select v_b.id, a.id, a.name, a.price, a.price_is_from
      from addons a join service_addons sa on sa.addon_id = a.id and sa.service_id = p_service_id
     where a.id = any(p_addon_ids)
     order by a.sort_order;
  end if;

  perform set_config('app.booking_notify', '', true);
  perform set_config('app.booking_remind', '', true);
  return v_b;
end; $$;
revoke all on function staff_book_manual(text, uuid, uuid, date, time, time, text, text, text, text, uuid[], boolean, boolean, boolean) from public, authenticated;
grant execute on function staff_book_manual(text, uuid, uuid, date, time, time, text, text, text, text, uuid[], boolean, boolean, boolean) to anon, service_role;

-- ═══ 3. KANI'S COLOUR TIMES ═══
create table if not exists colour_pattern_weekday (
  staff_id uuid not null references staff(id) on delete cascade,
  weekday  int  not null check (weekday between 0 and 6),
  pattern  text not null check (pattern in ('11-15', '12-16', 'either')),
  early_hour boolean not null default false,
  primary key (staff_id, weekday)
);
-- A date row changes the times, the 11:00 switch, or both; null follows the week.
create table if not exists colour_pattern_date (
  staff_id uuid not null references staff(id) on delete cascade,
  date     date not null,
  pattern  text check (pattern in ('11-15', '12-16', 'either')),
  early_hour boolean,
  set_at   timestamptz not null default now(),
  primary key (staff_id, date),
  check (pattern is not null or early_hour is not null)
);
alter table colour_pattern_weekday enable row level security;
alter table colour_pattern_date enable row level security;

-- Kani, Monday to Friday, as today: 11:00 and 15:00.
insert into colour_pattern_weekday (staff_id, weekday, pattern)
select st.id, d, '11-15' from staff st, generate_series(1, 5) d
 where st.name like 'Kani%'
on conflict do nothing;

create or replace function colour_pattern(p_staff_id uuid, p_date date)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    (select pattern from colour_pattern_date where staff_id = p_staff_id and date = p_date),
    (select pattern from colour_pattern_weekday where staff_id = p_staff_id and weekday = extract(dow from p_date)::int));
$$;

-- The colour starts still open that day: the pattern's times, and once a colour
-- is booked at one of them, only its partner four hours away.
create or replace function colour_starts(p_staff_id uuid, p_date date)
returns time[] language plpgsql stable security definer set search_path = public as $$
declare v_p text := colour_pattern(p_staff_id, p_date); v_all time[]; v_booked time[];
begin
  if v_p is null then return null; end if;
  v_all := case v_p
    when '11-15' then array['11:00', '15:00']::time[]
    when '12-16' then array['12:00', '16:00']::time[]
    else array['11:00', '12:00', '15:00', '16:00']::time[] end;
  select array_agg(b.start_time) into v_booked
    from bookings b join services s on s.id = b.service_id
   where b.staff_id = p_staff_id and b.date = p_date and b.status <> 'cancelled'
     and (b.end_time - b.start_time) >= interval '240 minutes'
     and s.category not in ('Bridal', 'Special Occasions')
     and b.start_time = any(array['11:00', '12:00', '15:00', '16:00']::time[]);
  if v_booked is null then return v_all; end if;
  return array(select t from unnest(v_all) t
                where exists (select 1 from unnest(v_booked) s
                               where t = s + interval '4 hours' or t = s - interval '4 hours'));
end; $$;

-- Whether a colour could still start that day once p_start-p_end is taken.
-- Consultations sit inside other appointments, so they never stand in the way.
create or replace function colour_start_survives(p_staff_id uuid, p_date date, p_start time, p_end time)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from unnest(coalesce(colour_starts(p_staff_id, p_date), '{}'::time[])) t
     where not (t < p_end and t + interval '240 minutes' > p_start)
       and not exists (
         select 1 from bookings b join services s on s.id = b.service_id
          where b.staff_id = p_staff_id and b.date = p_date and b.status <> 'cancelled'
            and (b.status <> 'pending' or b.hold_expires_at is null or b.hold_expires_at > now())
            and s.category is distinct from 'Consultation'
            and b.start_time < t + interval '240 minutes' and b.end_time > t)
       and not exists (
         select 1 from blocked_slots s
          where s.date = p_date and (s.staff_id = p_staff_id or s.staff_id is null)
            and s.start_time < t + interval '240 minutes' and s.end_time > t));
$$;
-- Whether she takes a short appointment at 11:00 before a 12:00 colour.
create or replace function colour_early_hour(p_staff_id uuid, p_date date)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(
    (select early_hour from colour_pattern_date where staff_id = p_staff_id and date = p_date),
    (select early_hour from colour_pattern_weekday where staff_id = p_staff_id and weekday = extract(dow from p_date)::int),
    false);
$$;
revoke all on function colour_pattern(uuid, date), colour_starts(uuid, date), colour_start_survives(uuid, date, time, time),
  colour_early_hour(uuid, date)
  from public, anon, authenticated;

-- For the booking page and the panel: the weekday settings, and every date
-- changed from today on. Nothing private in it.
create or replace function get_colour_patterns()
returns table (staff_id uuid, weekday int, date date, pattern text, early_hour boolean)
language sql stable security definer set search_path = public as $$
  select w.staff_id, w.weekday, null::date, w.pattern, w.early_hour from colour_pattern_weekday w
  union all
  select d.staff_id, null::int, d.date, d.pattern, d.early_hour from colour_pattern_date d
   where d.date >= (now() at time zone 'Europe/Oslo')::date - 1;
$$;
revoke all on function get_colour_patterns() from public;
grant execute on function get_colour_patterns() to anon, authenticated, service_role;

-- p_date set: that day only (p_pattern null puts it back to the weekday's).
-- p_date null: every such weekday.
create or replace function staff_set_colour_pattern(p_pin text, p_staff_id uuid, p_weekday int, p_date date, p_pattern text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if p_pattern is not null and p_pattern not in ('11-15', '12-16', 'either') then
    raise exception 'Unknown colour times';
  end if;
  if p_date is not null then
    if p_pattern is null then
      update colour_pattern_date set pattern = null, set_at = now() where staff_id = p_staff_id and date = p_date and early_hour is not null;
      delete from colour_pattern_date where staff_id = p_staff_id and date = p_date and early_hour is null;
    else
      insert into colour_pattern_date (staff_id, date, pattern) values (p_staff_id, p_date, p_pattern)
      on conflict (staff_id, date) do update set pattern = excluded.pattern, set_at = now();
    end if;
  elsif p_weekday between 0 and 6 and p_pattern is not null then
    insert into colour_pattern_weekday (staff_id, weekday, pattern) values (p_staff_id, p_weekday, p_pattern)
    on conflict (staff_id, weekday) do update set pattern = excluded.pattern;
  else
    raise exception 'Say which day';
  end if;
end; $$;
revoke all on function staff_set_colour_pattern(text, uuid, int, date, text) from public, authenticated;
grant execute on function staff_set_colour_pattern(text, uuid, int, date, text) to anon, service_role;

-- The 11:00 switch. p_date set: that day only (p_on null follows the week again).
-- p_date null: every such weekday.
create or replace function staff_set_colour_early_hour(p_pin text, p_staff_id uuid, p_weekday int, p_date date, p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if p_date is not null then
    if p_on is null then
      update colour_pattern_date set early_hour = null, set_at = now() where staff_id = p_staff_id and date = p_date and pattern is not null;
      delete from colour_pattern_date where staff_id = p_staff_id and date = p_date and pattern is null;
    else
      insert into colour_pattern_date (staff_id, date, early_hour) values (p_staff_id, p_date, p_on)
      on conflict (staff_id, date) do update set early_hour = excluded.early_hour, set_at = now();
    end if;
  elsif p_weekday between 0 and 6 and p_on is not null then
    update colour_pattern_weekday set early_hour = p_on where staff_id = p_staff_id and weekday = p_weekday;
    if not found then raise exception 'Set the colour times for that weekday first'; end if;
  else
    raise exception 'Say which day';
  end if;
end; $$;
revoke all on function staff_set_colour_early_hour(text, uuid, int, date, boolean) from public, authenticated;
grant execute on function staff_set_colour_early_hour(text, uuid, int, date, boolean) to anon, service_role;

-- The booking rules learn the pattern. Each change is one line, and a stylist
-- without a pattern (colour_pattern null) takes exactly the old path.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'v_by_date boolean := false;',
  'v_by_date boolean := false; v_pattern text;');

select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'v_weekday := extract(dow from p_date); v_staff_weekend := not p_enforce_horizon and v_weekday in (0, 6);',
  'v_weekday := extract(dow from p_date); v_staff_weekend := not p_enforce_horizon and v_weekday in (0, 6); v_pattern := colour_pattern(p_staff_id, p_date);
  -- Morning colour at 12:00 (not an 11 & 15 day): before 12:00 only with the
  -- 11:00 switch on, and finished by 12:00.
  if v_pattern in (''12-16'', ''either'') and not v_staff_weekend
     and not v_daily_limited and not v_is_bridal and v_service_name <> ''Consultation''
     and p_start_time < time ''12:00''
     and not (array[''11:00'', ''15:00'']::time[] @> coalesce(colour_starts(p_staff_id, p_date), ''{}''::time[]))
     and not (colour_early_hour(p_staff_id, p_date) and v_end_time <= time ''12:00'') then
    raise exception ''This time is not available for this stylist'';
  end if;');

-- No colour booked yet: the day is held for one only while a colour start is still free.
-- (Anchored on the line after that block. The SQL editor's "enable RLS" step
-- misread the block's own last line as creating a table.)
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'if v_has_pol and not p_allow_overlap then',
  'if v_has_pol and v_colour_start is null and v_pattern is not null then
    v_colour_hold_over := (v_pol.colour_hold_days is not null and p_date - current_date <= v_pol.colour_hold_days)
                          or not colour_start_survives(p_staff_id, p_date, time ''00:00'', time ''00:00'');
  end if;

  if v_has_pol and not p_allow_overlap then');

-- A four-hour colour starts only at one of the day's colour times.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'if v_schedule_count > 0 and not v_staff_weekend then',
  'if v_schedule_count > 0 and not v_staff_weekend and v_pattern is not null and v_daily_limited then
    if not (p_start_time = any(colour_starts(p_staff_id, p_date))) then
      raise exception ''This time is not available for this stylist'';
    end if;
  elsif v_schedule_count > 0 and not v_staff_weekend then');

-- A 12:00 colour is the morning one: she finishes late, and 11:00 stays open.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'if v_colour_start <= v_open and v_pol.close_after_early is not null then',
  'if (v_colour_start <= v_open or (v_pattern is not null and v_colour_start < time ''13:00'')) and v_pol.close_after_early is not null then');

-- 12:00 & 16:00 or Either, no colour yet: anything that leaves one free.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'elsif not v_daily_limited and not v_is_bridal and not v_colour_hold_over then',
  'elsif not v_daily_limited and not v_is_bridal and not v_colour_hold_over
          and coalesce(v_pattern, ''11-15'') <> ''11-15'' then
      if v_service_name <> ''Consultation''
         and not colour_start_survives(p_staff_id, p_date, p_start_time, v_end_time) then
        raise exception ''That time would leave no room for a colour appointment - please pick another time'';
      end if;
    elsif not v_daily_limited and not v_is_bridal and not v_colour_hold_over then');

-- ═══ 4. THE WAITING LIST ═══
alter table waitlist_entries add column if not exists added_by_staff boolean not null default false;

create or replace function staff_waitlist(p_pin text)
returns table (
  id uuid, customer_name text, customer_phone text, customer_email text,
  service_id uuid, service_name text, staff_id uuid, staff_name text,
  earliest_date date, latest_date date, notes text, lang text, created_at timestamptz,
  added_by_staff boolean, offers int, last_offer_at timestamptz
) language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
    select w.id, w.customer_name, w.customer_phone, w.customer_email,
           w.service_id, s.name, w.staff_id, st.name,
           w.earliest_date, w.latest_date, w.notes, w.lang, w.created_at, w.added_by_staff,
           (select count(*)::int from waitlist_offers o where o.entry_id = w.id),
           (select max(o.sent_at) from waitlist_offers o where o.entry_id = w.id)
      from waitlist_entries w
      join services s on s.id = w.service_id
      left join staff st on st.id = w.staff_id
     where w.active
       and (w.latest_date is null or w.latest_date >= (now() at time zone 'Europe/Oslo')::date)
     order by w.created_at;
end; $$;

create or replace function staff_waitlist_add(
  p_pin text, p_name text, p_phone text, p_email text, p_service_id uuid, p_staff_id uuid,
  p_earliest date, p_latest date, p_notes text default null, p_lang text default 'no',
  p_confirm boolean default true
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'A name is required'; end if;
  if coalesce(trim(p_phone), '') = '' then raise exception 'A phone number is required'; end if;
  if not exists (select 1 from services where id = p_service_id) then raise exception 'Unknown service'; end if;
  if p_latest is not null and p_earliest is not null and p_latest < p_earliest then
    raise exception 'The last day is before the first';
  end if;

  update waitlist_entries set active = false, removed_at = now(), removed_reason = 'replaced by a newer request'
   where phone_key(customer_phone) = phone_key(p_phone) and service_id = p_service_id and active;

  insert into waitlist_entries (
    customer_name, customer_phone, customer_email, service_id, staff_id,
    earliest_date, latest_date, notes, consent_text, consent_sms, lang, added_by_staff
  ) values (
    trim(p_name), trim(p_phone), nullif(trim(coalesce(p_email, '')), ''), p_service_id, p_staff_id,
    coalesce(p_earliest, (now() at time zone 'Europe/Oslo')::date), p_latest,
    nullif(trim(coalesce(p_notes, '')), ''),
    'Asked the salon to be told by email when a time opens (added in the staff panel).',
    false, case when p_lang = 'en' then 'en' else 'no' end, true
  ) returning id into v_id;

  if coalesce(p_confirm, true) and coalesce(trim(p_email), '') <> '' then
    perform enqueue_waitlist_message(v_id, 'waitlist_joined');
  end if;
  return v_id;
end; $$;

create or replace function staff_waitlist_remove(p_pin text, p_id uuid, p_reason text default 'removed by the salon')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  update waitlist_entries
     set active = false, removed_at = now(), removed_reason = coalesce(nullif(trim(p_reason), ''), 'removed by the salon')
   where id = p_id and active;
end; $$;

revoke all on function staff_waitlist(text) from public, authenticated;
revoke all on function staff_waitlist_add(text, text, text, text, uuid, uuid, date, date, text, text, boolean) from public, authenticated;
revoke all on function staff_waitlist_remove(text, uuid, text) from public, authenticated;
grant execute on function staff_waitlist(text) to anon, service_role;
grant execute on function staff_waitlist_add(text, text, text, text, uuid, uuid, date, date, text, text, boolean) to anon, service_role;
grant execute on function staff_waitlist_remove(text, uuid, text) to anon, service_role;

-- Whether this client could book this exact time online: the real booking rules
-- are run and then undone, so it can never disagree with the booking page's
-- final check.
create or replace function waitlist_slot_fits(p_service_id uuid, p_staff_id uuid, p_date date, p_start time)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if extract(isodow from p_date) in (6, 7) then return false; end if;
  if p_start = time '17:00' and second_client_1700_closed(p_staff_id, p_date) then return false; end if;
  begin
    perform set_config('app.booking_notify', 'false', true);
    perform book_appointment_core(p_service_id, p_staff_id, p_date, p_start,
      'Waiting list check', 'kontroll@studioserena.no', '+4791234567', null, null, false, true, true);
    raise exception 'WAITLIST_FITS';
  exception when others then
    -- Everything inside, the setting included, is undone here.
    return sqlerrm = 'WAITLIST_FITS';
  end;
end; $$;

create or replace function enqueue_waitlist_opening(p_entry_id uuid, p_staff_id uuid, p_date date, p_start time)
returns void language plpgsql security definer set search_path = public as $$
declare v_e waitlist_entries; v_svc services; v_staff text; v_slug text;
begin
  select * into v_e from waitlist_entries where id = p_entry_id;
  if v_e.id is null or coalesce(trim(v_e.customer_email), '') = '' then return; end if;
  select * into v_svc from services where id = v_e.service_id;
  select name into v_staff from staff where id = p_staff_id;
  v_slug := trim(both '-' from regexp_replace(
    replace(replace(replace(lower(v_svc.name), 'æ', 'ae'), 'ø', 'o'), 'å', 'a'), '[^a-z0-9]+', '-', 'g'));

  insert into message_outbox (booking_id, message_key, lang, email, phone, sms_consent, context, send_after, status)
  values (
    null, 'waitlist_opening', v_e.lang, trim(v_e.customer_email), nullif(trim(coalesce(v_e.customer_phone, '')), ''), false,
    jsonb_build_object(
      'customerName',  coalesce(split_part(v_e.customer_name, ' ', 1), v_e.customer_name),
      'serviceName',   v_svc.name,
      'serviceNameNo', coalesce(nullif(v_svc.name_no, ''), v_svc.name),
      'staffName',     coalesce(v_staff, ''),
      'date',          to_char(p_date, 'YYYY-MM-DD'),
      'startTime',     to_char(p_start, 'HH24:MI'),
      'endTime',       to_char(p_start + make_interval(mins => v_svc.duration_minutes), 'HH24:MI'),
      'bookUrl',       get_site_url() || '/book/' || v_slug || '?staff=' || p_staff_id || '&date=' || to_char(p_date, 'YYYY-MM-DD'),
      'leaveUrl',      get_site_url() || '/waitlist-leave/' || v_e.unsubscribe_token
    ),
    now(), 'pending');
end; $$;

-- Every 10 minutes: each appointment cancelled in the last two weeks that is
-- still ahead (at least 3 hours) is offered to the waiting list, 3 people at a
-- time, the next 3 two hours later, at most 5 rounds. Someone who cannot book
-- that exact time online is skipped, so nobody is emailed a time they cannot
-- take; a slot that has been booked again simply stops fitting anyone.
create or replace function waitlist_sweep()
returns int language plpgsql security definer set search_path = public as $$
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
revoke all on function waitlist_slot_fits(uuid, uuid, date, time), enqueue_waitlist_opening(uuid, uuid, date, time), waitlist_sweep()
  from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'waitlist-sweep';
select cron.schedule('waitlist-sweep', '*/10 * * * *', 'select waitlist_sweep()');

-- ═══ THE RULES, TRIED ON MADE-UP BOOKINGS AND UNDONE AGAIN ═══
create temp table if not exists check_0091 (result text, expected text);
truncate check_0091;
do $$
declare
  v_kani uuid; v_bal uuid; v_cut uuid; v_res text := ''; v_day date; v_free date[] := '{}';
  v_mon1 date; v_mon2 date; v_tue date; v_wed1 date; v_wed2 date; v_thu1 date; v_thu2 date; v_wl uuid;
  v_bk bookings;
begin
  select id into v_kani from staff where name like 'Kani%' limit 1;
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_cut from services where name = 'Haircut + Wash + Blowdry';

  -- Weekdays about seven weeks ahead with nothing for Kani and the salon open.
  v_day := current_date + 45;
  while coalesce(array_length(v_free, 1), 0) < 25 and v_day < current_date + 85 loop
    if extract(isodow from v_day) < 6
       and not exists (select 1 from bookings b where b.staff_id = v_kani and b.date = v_day and b.status <> 'cancelled')
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id = v_kani or s.staff_id is null))
       and not (select closed from salon_day(v_day)) then
      v_free := v_free || v_day;
    end if;
    v_day := v_day + 1;
  end loop;
  select min(d) filter (where extract(isodow from d) = 1) into v_mon1 from unnest(v_free) d;
  select min(d) filter (where extract(isodow from d) = 1 and d > v_mon1) into v_mon2 from unnest(v_free) d;
  select min(d) filter (where extract(isodow from d) = 2) into v_tue from unnest(v_free) d;
  select min(d) filter (where extract(isodow from d) = 3) into v_wed1 from unnest(v_free) d;
  select min(d) filter (where extract(isodow from d) = 3 and d > v_wed1) into v_wed2 from unnest(v_free) d;
  select min(d) filter (where extract(isodow from d) = 4) into v_thu1 from unnest(v_free) d;
  select min(d) filter (where extract(isodow from d) = 4 and d > v_thu1) into v_thu2 from unnest(v_free) d;

  begin
    perform set_config('app.booking_notify', 'false', true);

    insert into colour_pattern_date (staff_id, date, pattern) values
      (v_kani, v_thu1, '12-16'), (v_kani, v_mon1, 'either'), (v_kani, v_wed1, '12-16'),
      (v_kani, v_wed2, '12-16'), (v_kani, v_thu2, 'either');

    -- Tuesday, as before (11 & 15)
    begin perform book_appointment_core(v_bal, v_kani, v_tue, '12:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'a:ok '; exception when others then v_res := v_res || 'a:no '; end;
    begin perform book_appointment_core(v_bal, v_kani, v_tue, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'b:ok '; exception when others then v_res := v_res || 'b:no '; end;
    -- Thursday set to 12 & 16
    begin perform book_appointment_core(v_bal, v_kani, v_thu1, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'c:ok '; exception when others then v_res := v_res || 'c:no '; end;
    begin perform book_appointment_core(v_bal, v_kani, v_thu1, '12:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'd:ok '; exception when others then v_res := v_res || 'd:no '; end;
    begin perform book_appointment_core(v_bal, v_kani, v_thu1, '16:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'e:ok '; exception when others then v_res := v_res || 'e:no '; end;
    -- Monday set to Either: a 16:00 colour, then shorter work from 12:00
    begin perform book_appointment_core(v_bal, v_kani, v_mon1, '16:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'f:ok '; exception when others then v_res := v_res || 'f:no '; end;
    begin perform book_appointment_core(v_cut, v_kani, v_mon1, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'g:ok '; exception when others then v_res := v_res || 'g:no '; end;
    begin perform book_appointment_core(v_cut, v_kani, v_mon1, '12:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'h:ok '; exception when others then v_res := v_res || 'h:no '; end;
    -- Wednesday set to 12 & 16, nothing booked: 11:00 only once the 11:00
    -- switch is on; 13:00 fine
    begin perform book_appointment_core(v_cut, v_kani, v_wed1, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'q:ok '; exception when others then v_res := v_res || 'q:no '; end;
    update colour_pattern_date set early_hour = true where staff_id = v_kani and date = v_wed1;
    begin perform book_appointment_core(v_cut, v_kani, v_wed1, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'i:ok '; exception when others then v_res := v_res || 'i:no '; end;
    begin perform book_appointment_core(v_cut, v_kani, v_wed1, '13:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'j:ok '; exception when others then v_res := v_res || 'j:no '; end;
    -- another such Wednesday: 13:00, then 16:00 would leave no colour start
    begin perform book_appointment_core(v_cut, v_kani, v_wed2, '13:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'k:ok '; exception when others then v_res := v_res || 'k:no '; end;
    begin perform book_appointment_core(v_cut, v_kani, v_wed2, '16:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'l:ok '; exception when others then v_res := v_res || 'l:no '; end;
    -- Thursday set to Either: 11:00 booked, so 16:00 no and 15:00 yes
    begin perform book_appointment_core(v_bal, v_kani, v_thu2, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'm:ok '; exception when others then v_res := v_res || 'm:no '; end;
    begin perform book_appointment_core(v_bal, v_kani, v_thu2, '16:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'n:ok '; exception when others then v_res := v_res || 'n:no '; end;
    begin perform book_appointment_core(v_bal, v_kani, v_thu2, '15:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true); v_res := v_res || 'o:ok '; exception when others then v_res := v_res || 'o:no '; end;

    -- The waiting list: a 11:00 colour on the second Monday is cancelled, and
    -- someone waiting for one with Kani gets the email.
    v_bk := book_appointment_core(v_bal, v_kani, v_mon2, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0091', null, false, true, true);
    update bookings set status = 'cancelled', cancelled_at = now() where id = v_bk.id;
    insert into waitlist_entries (customer_name, customer_phone, customer_email, service_id, staff_id, earliest_date, consent_text, lang)
    values ('Check Waiting', '+4791234568', 'kontroll@studioserena.no', v_bal, v_kani, v_mon2 - 3, 'check', 'en')
    returning id into v_wl;
    perform waitlist_sweep();
    v_res := v_res || 'p:' || case when exists (
      select 1 from message_outbox where message_key = 'waitlist_opening' and email = 'kontroll@studioserena.no'
         and context->>'date' = to_char(v_mon2, 'YYYY-MM-DD') and context->>'startTime' = '11:00') then 'ok' else 'no' end;

    raise exception 'UNDO_0091_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0091_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  insert into check_0091 values (trim(v_res), 'a:no b:ok c:no d:ok e:ok f:ok g:no h:ok q:no i:ok j:ok k:ok l:no m:ok n:no o:ok p:ok');
end $$;

-- ═══ CHECK ═══
select
  (select 'booked_online' = any(proargnames) from pg_proc where proname = 'get_staff_schedule')               as says_online_or_salon,
  has_function_privilege('anon', 'staff_book_manual(text, uuid, uuid, date, time, time, text, text, text, text, uuid[], boolean, boolean, boolean)', 'execute') as manual_any_time,
  (select prosrc like '%colour_starts(p_staff_id, p_date)%' from pg_proc where proname = 'book_appointment_core') as kani_times_in_rules,
  (select count(*) = 5 from colour_pattern_weekday w join staff s on s.id = w.staff_id where s.name like 'Kani%')  as kani_weekdays_set,
  exists (select 1 from cron.job where jobname = 'waitlist-sweep' and active)                                    as waitlist_emails_on,
  (select result = expected from check_0091)                                                                     as rules_tried_and_undone,
  (select result from check_0091)                                                                                as details;
