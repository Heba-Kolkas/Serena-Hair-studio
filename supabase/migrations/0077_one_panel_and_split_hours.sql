-- 0077 - One panel for the whole team, and opening hours that can be split.
--
-- Asked for on 3 December 2026:
--   "one panel for everything ... everyone can see everything ... only the
--    owner can export the data", "the owner-only stuff to be a button ...
--    only the one who knows a specific pin or password can enter it",
--   "closing the salon for a day or changing salon's opening hour put it for
--    everyone", and "close from 11 till 1 and open from 1 till 4 and close
--    from 4 till 5 and open from 5 till 6".
--
-- 1. SCHEDULING WITH THE TEAM PIN. Moving an appointment, the list of all
--    bookings, blocking time for anyone (the whole salon too), opening hours
--    and stylists' own closing times now take the team PIN. The owner PIN
--    still works for all of them, because it passes verify_staff_pin.
--    Moving was already offered to everyone in the panel, but the database
--    refused anyone without the owner PIN ("Invalid owner PIN").
--    Still owner only: exports, deleting a client's details, services,
--    prices, add-ons, staff, PINs and settings, fee write-offs, the activity
--    log and the daily totals.
--
-- 2. SPLIT OPENING HOURS. A day can have several openings, e.g. 13:00-16:00
--    and 17:00-18:00.
--      - business_hours.periods holds them for a weekday. It is empty when the
--        day is one stretch; open_time and close_time stay the first opening
--        and the last closing, so everything that reads them still works.
--      - salon_date_hours holds one date's own hours, or closes it all day.
--    salon_day(date) gives the hours that really apply on a date.
--    salon_closed_times(from, to) turns them into closed stretches:
--      - between two openings, and before the first one, on every day;
--      - after the last one too, on a date that closes earlier than usual.
--    On a weekly day the stretches cover every stylist except one who opens
--    his own days (Hadi), because those days are his. A date's own hours
--    cover everyone.
--    get_blocked_slots(from, to) returns blocked time plus these stretches.
--    The booking page and the panel read it, and so does the database when a
--    booking is made, so nobody can be booked while the salon is closed.
--
-- 3. Whole-salon blocks now record who made or removed them in the
--    activity log, now that anyone can close the salon.
--
-- 4. PINs: the team PIN must be 4-8 digits (the sign-in box is a number pad
--    that takes 8), the owner PIN or password at least 4 characters, and the
--    two must differ.
--
-- Run it whole in the Supabase SQL editor. Safe to run twice.

begin;

-- ── 1. TEAM PIN FOR SCHEDULING ──
-- The same one-line owner check opens each of these. It is swapped for the
-- team check, and the function is otherwise left exactly as it is.
do $$
declare
  v_owner text := 'if not is_owner_pin(p_pin) then raise exception ''Invalid owner PIN''; end if;';
  v_team  text := 'if not verify_staff_pin(p_pin) then raise exception ''Invalid PIN''; end if;';
  v_fn regprocedure;
  v_def text;
begin
  foreach v_fn in array array[
    'public.admin_reschedule_booking(text, uuid, date, time, uuid, uuid)'::regprocedure,
    'public.admin_get_bookings(text, date, text)'::regprocedure,
    'public.admin_get_bookings_in_range(text, date, date, uuid)'::regprocedure,
    'public.admin_get_staff_hours_overrides(text)'::regprocedure,
    'public.admin_upsert_staff_hours_override(text, uuid, integer, time)'::regprocedure,
    'public.admin_delete_staff_hours_override(text, uuid)'::regprocedure,
    'public.admin_update_booking_status(text, uuid, text)'::regprocedure
  ] loop
    v_def := pg_get_functiondef(v_fn);
    if position(v_team in v_def) > 0 then continue; end if;   -- already done
    if (length(v_def) - length(replace(v_def, v_owner, ''))) / length(v_owner) <> 1 then
      raise exception '0077: % does not have the expected owner check - nothing was changed', v_fn;
    end if;
    execute replace(v_def, v_owner, v_team);
  end loop;
end $$;

-- ── 2. OPENING HOURS ──
alter table business_hours add column if not exists periods jsonb;

create table if not exists salon_date_hours (
  date date primary key,
  closed boolean not null default false,
  periods jsonb,
  note text,
  updated_at timestamptz not null default now(),
  updated_by uuid references staff(id) on delete set null
);
-- Read through get_opening_hours and written through salon_set_date_hours;
-- nothing reads or writes the table directly.
alter table salon_date_hours enable row level security;

alter table activity_log drop constraint if exists activity_log_action_check;
alter table activity_log add constraint activity_log_action_check check (action = any (array[
  'arrived', 'no_show', 'confirmed', 'block_created', 'block_removed',
  'data_export', 'client_data_deleted', 'hours_changed']));

-- Openings as the panel sends them -> sorted, checked, "HH:MM".
create or replace function salon_clean_periods(p_periods jsonb)
returns jsonb language plpgsql immutable set search_path = public as $$
declare v_out jsonb := '[]'::jsonb; v_prev time; r record;
begin
  if p_periods is null or jsonb_typeof(p_periods) <> 'array' or jsonb_array_length(p_periods) = 0 then
    raise exception 'Add an opening time, or tick Closed';
  end if;
  if jsonb_array_length(p_periods) > 6 then
    raise exception 'That is more openings than one day can hold';
  end if;
  for r in
    select nullif(x->>'start', '')::time as s, nullif(x->>'end', '')::time as e
      from jsonb_array_elements(p_periods) x
     order by 1
  loop
    if r.s is null or r.e is null then raise exception 'Every opening needs a start and an end time'; end if;
    if r.e <= r.s then
      raise exception 'An opening ends before it starts (% to %)', to_char(r.s, 'HH24:MI'), to_char(r.e, 'HH24:MI');
    end if;
    if v_prev is not null and r.s < v_prev then raise exception 'Two openings overlap - check the times'; end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('start', to_char(r.s, 'HH24:MI'), 'end', to_char(r.e, 'HH24:MI')));
    v_prev := r.e;
  end loop;
  return v_out;
end; $$;

create or replace function salon_periods_text(p_periods jsonb)
returns text language sql immutable set search_path = public as $$
  select string_agg((x->>'start') || '–' || (x->>'end'), ', ' order by x->>'start')
    from jsonb_array_elements(coalesce(p_periods, '[]'::jsonb)) x
$$;

-- The hours that apply on one date: its own, or else the weekday's.
create or replace function salon_day(p_date date)
returns table(closed boolean, open_time time, close_time time, periods jsonb, is_special boolean, note text)
language sql stable security definer set search_path = public as $$
  select d.closed,
         case when d.closed then null else (d.periods->0->>'start')::time end,
         case when d.closed then null else (d.periods->(-1)->>'end')::time end,
         case when d.closed then '[]'::jsonb else d.periods end,
         true, d.note
    from salon_date_hours d
   where d.date = p_date
  union all
  select coalesce(bh.closed, true), bh.open_time, bh.close_time,
         case when coalesce(bh.closed, true) then '[]'::jsonb
              else coalesce(bh.periods, jsonb_build_array(jsonb_build_object(
                     'start', to_char(bh.open_time, 'HH24:MI'), 'end', to_char(bh.close_time, 'HH24:MI')))) end,
         false, null::text
    from business_hours bh
   where bh.weekday = extract(dow from p_date)::int
     and not exists (select 1 from salon_date_hours d where d.date = p_date)
$$;

-- When the salon is closed inside or around its opening hours, as blocks.
-- kind: closed_day | break | before_open | after_close.
create or replace function salon_closed_times(p_from date, p_to date)
returns table(staff_id uuid, date date, start_time time, end_time time, kind text, reason text)
language sql stable security definer set search_path = public as $$
  with days as (
    select p_from + i as day
      from generate_series(0, least(p_to, p_from + 400) - p_from) i
  ),
  sd as (
    select dd.day, s.closed, s.periods, s.is_special, s.note,
           (select bh.close_time from business_hours bh
             where bh.weekday = extract(dow from dd.day)::int and not bh.closed) as usual_close
      from days dd cross join lateral salon_day(dd.day) s
  ),
  p as (
    select sd.day, sd.is_special, sd.note, sd.usual_close,
           (x->>'start')::time as s,
           (x->>'end')::time as e,
           lead((x->>'start')::time) over w as next_s,
           row_number() over w as n
      from sd cross join lateral jsonb_array_elements(sd.periods) x
     where not sd.closed
    window w as (partition by sd.day order by (x->>'start')::time)
  ),
  shapes as (
    select sd.day, time '00:00' as s, time '23:59' as e, 'closed_day' as kind,
           coalesce(sd.note, 'Salon closed') as reason, true as everyone
      from sd where sd.is_special and sd.closed
    union all
    select p.day, p.e, p.next_s, 'break', coalesce(p.note, 'Salon closed'), p.is_special
      from p where p.next_s is not null and p.next_s > p.e
    union all
    select p.day, time '00:00', p.s, 'before_open', 'Not open yet', p.is_special
      from p where p.n = 1 and p.s > time '00:00'
    union all
    -- After the last opening only on a date that closes earlier than that
    -- weekday usually does. On an ordinary day an appointment that starts
    -- before closing may run past it, as Hassan's 17:00 does.
    select p.day, p.e, time '23:59', 'after_close', 'Closed', true
      from p where p.is_special and p.next_s is null and p.usual_close is not null and p.e < p.usual_close
  )
  select null::uuid, sh.day, sh.s, sh.e, sh.kind, sh.reason
    from shapes sh where sh.everyone
  union all
  select st.id, sh.day, sh.s, sh.e, sh.kind, sh.reason
    from shapes sh
    join staff st on st.active and st.bookable and not coalesce(st.works_by_date, false)
   where not sh.everyone
$$;

-- Blocked time plus the closed stretches above, for the booking page, the
-- panel and book_appointment_core. A closed stretch has from_hours = true
-- and an id that is not a blocked_slots id, so it cannot be removed as a block.
create or replace function get_blocked_slots(p_from date, p_to date)
returns table(id text, staff_id uuid, date date, start_time time, end_time time,
              reason text, created_at timestamptz, from_hours boolean, kind text)
language sql stable security definer set search_path = public as $$
  select b.id::text, b.staff_id, b.date, b.start_time, b.end_time, b.reason, b.created_at, false, 'block'
    from blocked_slots b
   where b.date between p_from and least(p_to, p_from + 400)
  union all
  select 'hours:' || c.date || ':' || coalesce(c.staff_id::text, 'all') || ':' || to_char(c.start_time, 'HH24MI'),
         c.staff_id, c.date, c.start_time, c.end_time, c.reason, null::timestamptz, true, c.kind
    from salon_closed_times(p_from, p_to) c
$$;

-- Weekly hours (date null) and dates with their own hours (date set).
create or replace function get_opening_hours(p_from date default null, p_to date default null)
returns table(weekday int, date date, open_time time, close_time time, closed boolean, periods jsonb, note text)
language sql stable security definer set search_path = public as $$
  select bh.weekday, null::date, bh.open_time, bh.close_time, bh.closed,
         case when bh.closed then '[]'::jsonb
              else coalesce(bh.periods, jsonb_build_array(jsonb_build_object(
                     'start', to_char(bh.open_time, 'HH24:MI'), 'end', to_char(bh.close_time, 'HH24:MI')))) end,
         null::text
    from business_hours bh
  union all
  select extract(dow from d.date)::int, d.date,
         case when d.closed then null else (d.periods->0->>'start')::time end,
         case when d.closed then null else (d.periods->(-1)->>'end')::time end,
         d.closed,
         case when d.closed then '[]'::jsonb else d.periods end,
         d.note
    from salon_date_hours d
   where d.date >= coalesce(p_from, current_date - 1)
     and d.date <= coalesce(p_to, current_date + 400)
  order by 2 nulls first, 1
$$;

-- One weekday's hours, split or not. Anyone with the team PIN.
create or replace function salon_set_weekly_hours(
  p_pin text, p_weekday int, p_closed boolean, p_periods jsonb default null, p_actor_staff_id uuid default null)
returns business_hours
language plpgsql security definer set search_path = public as $$
declare
  v_p jsonb; v_old business_hours; v_row business_hours;
  v_day text := (array['Sundays','Mondays','Tuesdays','Wednesdays','Thursdays','Fridays','Saturdays'])[p_weekday + 1];
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if p_weekday is null or p_weekday not between 0 and 6 then raise exception 'Pick a day of the week'; end if;
  select * into v_old from business_hours where weekday = p_weekday;

  if coalesce(p_closed, false) then
    -- The openings are kept, so unticking Closed brings them back.
    insert into business_hours (weekday, open_time, close_time, closed, periods)
    values (p_weekday, coalesce(v_old.open_time, '11:00'), coalesce(v_old.close_time, '17:30'), true, v_old.periods)
    on conflict (weekday) do update set closed = true
    returning * into v_row;
  else
    v_p := salon_clean_periods(p_periods);
    insert into business_hours (weekday, open_time, close_time, closed, periods)
    values (p_weekday, (v_p->0->>'start')::time, (v_p->(-1)->>'end')::time, false,
            case when jsonb_array_length(v_p) > 1 then v_p end)
    on conflict (weekday) do update set
      open_time = excluded.open_time, close_time = excluded.close_time,
      closed = false, periods = excluded.periods
    returning * into v_row;
  end if;

  if v_old is distinct from v_row then
    insert into activity_log (actor_staff_id, action, detail)
    values (p_actor_staff_id, 'hours_changed',
            v_day || ': ' || case when v_row.closed then 'closed' else salon_periods_text(v_p) end);
  end if;
  return v_row;
end; $$;

-- One date's own hours, or closed all day. Anyone with the team PIN.
create or replace function salon_set_date_hours(
  p_pin text, p_date date, p_closed boolean, p_periods jsonb default null,
  p_note text default null, p_actor_staff_id uuid default null)
returns salon_date_hours
language plpgsql security definer set search_path = public as $$
declare
  v_p jsonb; v_row salon_date_hours;
  v_today date := (now() at time zone 'Europe/Oslo')::date;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if p_date is null then raise exception 'Pick a date'; end if;
  if p_date < v_today then raise exception 'That date has already passed'; end if;
  if p_date > v_today + 400 then raise exception 'That date is too far ahead'; end if;
  if not coalesce(p_closed, false) then v_p := salon_clean_periods(p_periods); end if;

  insert into salon_date_hours (date, closed, periods, note, updated_at, updated_by)
  values (p_date, coalesce(p_closed, false), v_p, nullif(trim(coalesce(p_note, '')), ''), now(), p_actor_staff_id)
  on conflict (date) do update set
    closed = excluded.closed, periods = excluded.periods, note = excluded.note,
    updated_at = now(), updated_by = excluded.updated_by
  returning * into v_row;

  insert into activity_log (actor_staff_id, action, detail)
  values (p_actor_staff_id, 'hours_changed',
          to_char(p_date, 'YYYY-MM-DD') || ': '
          || case when v_row.closed then 'closed all day' else salon_periods_text(v_row.periods) end
          || coalesce(' · ' || v_row.note, ''));
  return v_row;
end; $$;

-- Back to the weekday's normal hours.
create or replace function salon_clear_date_hours(p_pin text, p_date date, p_actor_staff_id uuid default null)
returns void
language plpgsql security definer set search_path = public as $$
declare v_row salon_date_hours;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  delete from salon_date_hours where date = p_date returning * into v_row;
  if v_row.date is not null then
    insert into activity_log (actor_staff_id, action, detail)
    values (p_actor_staff_id, 'hours_changed', to_char(p_date, 'YYYY-MM-DD') || ': back to the normal hours');
  end if;
end; $$;

-- Appointments already booked into time the salon is now closed, so whoever
-- changed the hours can ring those clients. Nothing is cancelled.
create or replace function salon_hours_clashes(p_pin text, p_from date, p_to date)
returns table(id uuid, date date, start_time time, end_time time, customer_name text,
              customer_phone text, service_name text, staff_name text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare v_from date := greatest(p_from, (now() at time zone 'Europe/Oslo')::date);
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
    select b.id, b.date, b.start_time, b.end_time, b.customer_name, b.customer_phone, s.name, st.name
      from bookings b
      join services s on s.id = b.service_id
      join staff st on st.id = b.staff_id
      cross join lateral salon_day(b.date) sd
      left join staff_hours_override sho on sho.staff_id = b.staff_id and sho.weekday = extract(dow from b.date)::int
     where b.date between v_from and least(p_to, v_from + 400)
       and b.status not in ('cancelled', 'completed', 'no_show')
       and (
         exists (select 1 from salon_closed_times(b.date, b.date) c
                  where (c.staff_id is null or c.staff_id = b.staff_id)
                    and c.start_time < b.end_time and c.end_time > b.start_time)
         or (not coalesce(st.works_by_date, false)
             and (sd.closed or b.start_time >= coalesce(sho.close_time, sd.close_time)))
       )
     order by b.date, b.start_time;
end; $$;

-- The old one-stretch call, kept for anything still using it. It now takes
-- the team PIN and clears any split, as it sets one stretch.
create or replace function admin_upsert_business_hours(
  p_pin text, p_weekday integer, p_open_time time, p_close_time time, p_closed boolean)
returns business_hours
language plpgsql security definer set search_path = public as $$
declare v_row business_hours;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  insert into business_hours (weekday, open_time, close_time, closed, periods)
  values (p_weekday, p_open_time, p_close_time, p_closed, null)
  on conflict (weekday) do update set open_time = excluded.open_time, close_time = excluded.close_time,
    closed = excluded.closed, periods = case when excluded.closed then business_hours.periods end
  returning * into v_row;
  return v_row;
end; $$;

-- ── 3. BLOCKS: TEAM PIN, AND WHO DID IT ──
drop function if exists admin_add_blocked_slot(text, uuid, date, time, time, text);
create or replace function admin_add_blocked_slot(
  p_pin text, p_staff_id uuid, p_date date, p_start_time time, p_end_time time,
  p_reason text default null, p_actor_staff_id uuid default null)
returns blocked_slots
language plpgsql security definer set search_path = public as $$
declare v_slot blocked_slots;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if p_end_time <= p_start_time then raise exception 'End time must be after start time'; end if;
  insert into blocked_slots (staff_id, date, start_time, end_time, reason)
  values (p_staff_id, p_date, p_start_time, p_end_time, p_reason)
  returning * into v_slot;
  insert into activity_log (actor_staff_id, subject_staff_id, action, detail)
  values (p_actor_staff_id, p_staff_id, 'block_created',
          to_char(p_date, 'YYYY-MM-DD') || ' · ' ||
          (case when p_start_time = '00:00' and p_end_time = '23:59' then 'All day'
                else to_char(p_start_time, 'HH24:MI') || '–' || to_char(p_end_time, 'HH24:MI') end) ||
          coalesce(' · ' || p_reason, ''));
  return v_slot;
end; $$;

drop function if exists admin_remove_blocked_slot(text, uuid);
create or replace function admin_remove_blocked_slot(p_pin text, p_id uuid, p_actor_staff_id uuid default null)
returns void
language plpgsql security definer set search_path = public as $$
declare v_slot blocked_slots;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  delete from blocked_slots where id = p_id returning * into v_slot;
  if v_slot.id is not null then
    insert into activity_log (actor_staff_id, subject_staff_id, action, detail)
    values (p_actor_staff_id, v_slot.staff_id, 'block_removed',
            to_char(v_slot.date, 'YYYY-MM-DD') || ' · ' ||
            (case when v_slot.start_time = '00:00' and v_slot.end_time = '23:59' then 'All day'
                  else to_char(v_slot.start_time, 'HH24:MI') || '–' || to_char(v_slot.end_time, 'HH24:MI') end) ||
            coalesce(' · ' || v_slot.reason, ''));
  end if;
end; $$;

-- A holiday: one row per day the salon is open (or, for a stylist who opens
-- his own days, per day he opened).
drop function if exists admin_add_blocked_range(text, uuid, date, date, time, time, text);
create or replace function admin_add_blocked_range(
  p_pin text, p_staff_id uuid, p_date_from date, p_date_to date,
  p_start_time time default '00:00', p_end_time time default '23:59',
  p_reason text default null, p_actor_staff_id uuid default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare v_day date; v_count int := 0;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if p_date_to < p_date_from then raise exception 'The end date is before the start date'; end if;
  if p_date_to - p_date_from > 180 then raise exception 'That range is longer than six months'; end if;
  if p_end_time <= p_start_time then raise exception 'End time must be after start time'; end if;

  v_day := p_date_from;
  while v_day <= p_date_to loop
    if exists (select 1 from salon_day(v_day) sd where not sd.closed and sd.open_time is not null)
       or (p_staff_id is not null and exists (
             select 1 from staff_working_days w where w.staff_id = p_staff_id and w.date = v_day)) then
      if not exists (
        select 1 from blocked_slots
         where date = v_day and start_time = p_start_time and end_time = p_end_time
           and staff_id is not distinct from p_staff_id
      ) then
        insert into blocked_slots (staff_id, date, start_time, end_time, reason)
        values (p_staff_id, v_day, p_start_time, p_end_time, p_reason);
        v_count := v_count + 1;
      end if;
    end if;
    v_day := v_day + 1;
  end loop;

  if v_count > 0 then
    insert into activity_log (actor_staff_id, subject_staff_id, action, detail)
    values (p_actor_staff_id, p_staff_id, 'block_created',
            to_char(p_date_from, 'YYYY-MM-DD') || ' to ' || to_char(p_date_to, 'YYYY-MM-DD') || ' · ' ||
            (case when p_start_time = '00:00' and p_end_time = '23:59' then 'All day'
                  else to_char(p_start_time, 'HH24:MI') || '–' || to_char(p_end_time, 'HH24:MI') end) ||
            coalesce(' · ' || p_reason, ''));
  end if;
  return v_count;
end; $$;

-- ── 4. PINS ──
create or replace function admin_set_pin(p_pin text, p_key text, p_new_value text)
returns void
language plpgsql security definer set search_path = public as $$
declare v_new text := trim(coalesce(p_new_value, ''));
begin
  if not is_owner_pin(p_pin) then raise exception 'Invalid owner PIN'; end if;
  if p_key not in ('staff_pin', 'owner_pin') then raise exception 'Invalid setting'; end if;
  if p_key = 'staff_pin' and v_new !~ '^[0-9]{4,8}$' then
    raise exception 'The team PIN must be 4 to 8 digits';
  end if;
  if p_key = 'owner_pin' and (length(v_new) < 4 or length(v_new) > 72) then
    raise exception 'The owner PIN or password must be 4 to 72 characters';
  end if;
  if exists (select 1 from app_settings
              where key = case when p_key = 'staff_pin' then 'owner_pin' else 'staff_pin' end
                and value = v_new) then
    raise exception 'The owner PIN and the team PIN must be different';
  end if;
  insert into app_settings (key, value, updated_at) values (p_key, v_new, now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
end; $$;

-- ── 5. EVERYTHING THAT READ THE WEEKDAY'S HOURS NOW READS THE DATE'S ──
do $$
declare
  v_fn regprocedure := 'public.book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_a1 text := 'from business_hours where weekday = v_weekday;';
  v_b1 text := 'from salon_day(p_date);';
  v_a2 text := E'select count(*) into v_conflict from blocked_slots\n    where (staff_id = p_staff_id or staff_id is null) and date = p_date';
  v_b2 text := E'select count(*) into v_conflict from get_blocked_slots(p_date, p_date)\n    where (staff_id = p_staff_id or staff_id is null) and date = p_date';
begin
  if position(v_b1 in v_def) = 0 then
    if (length(v_def) - length(replace(v_def, v_a1, ''))) / length(v_a1) <> 1
       or (length(v_def) - length(replace(v_def, v_a2, ''))) / length(v_a2) <> 1 then
      raise exception '0077: book_appointment_core is not as expected - nothing was changed';
    end if;
    execute replace(replace(v_def, v_a1, v_b1), v_a2, v_b2);
  end if;

  v_fn := 'public.hano_mail_due()'::regprocedure;
  v_def := pg_get_functiondef(v_fn);
  v_a1 := 'select not closed into v_open from business_hours where weekday = extract(dow from v_today)::int;';
  v_b1 := 'select not closed into v_open from salon_day(v_today);';
  if position(v_b1 in v_def) = 0 then
    if (length(v_def) - length(replace(v_def, v_a1, ''))) / length(v_a1) <> 1 then
      raise exception '0077: hano_mail_due is not as expected - nothing was changed';
    end if;
    execute replace(v_def, v_a1, v_b1);
  end if;
end $$;

create or replace function hano_upcoming_dates(p_today date)
returns date[]
language sql stable security definer set search_path = public as $$
  with d as (select (p_today + i)::date as day from generate_series(1, 14) as i),
       fo as (select min(d.day) as first_open
                from d cross join lateral salon_day(d.day) sd
               where not sd.closed)
  select array_agg(d.day order by d.day) from d, fo where d.day <= fo.first_open;
$$;

-- ── WHO MAY CALL WHAT ──
revoke all on function salon_clean_periods(jsonb) from public, anon, authenticated;
revoke all on function salon_periods_text(jsonb) from public, anon, authenticated;
revoke all on function salon_day(date) from public, anon, authenticated;
revoke all on function salon_closed_times(date, date) from public, anon, authenticated;

revoke all on function get_blocked_slots(date, date) from public;
grant execute on function get_blocked_slots(date, date) to anon, authenticated;
revoke all on function get_opening_hours(date, date) from public;
grant execute on function get_opening_hours(date, date) to anon, authenticated;

revoke all on function salon_set_weekly_hours(text, int, boolean, jsonb, uuid) from public;
grant execute on function salon_set_weekly_hours(text, int, boolean, jsonb, uuid) to anon, authenticated;
revoke all on function salon_set_date_hours(text, date, boolean, jsonb, text, uuid) from public;
grant execute on function salon_set_date_hours(text, date, boolean, jsonb, text, uuid) to anon, authenticated;
revoke all on function salon_clear_date_hours(text, date, uuid) from public;
grant execute on function salon_clear_date_hours(text, date, uuid) to anon, authenticated;
revoke all on function salon_hours_clashes(text, date, date) from public;
grant execute on function salon_hours_clashes(text, date, date) to anon, authenticated;

revoke all on function admin_add_blocked_slot(text, uuid, date, time, time, text, uuid) from public;
grant execute on function admin_add_blocked_slot(text, uuid, date, time, time, text, uuid) to anon, authenticated;
revoke all on function admin_remove_blocked_slot(text, uuid, uuid) from public;
grant execute on function admin_remove_blocked_slot(text, uuid, uuid) to anon, authenticated;
revoke all on function admin_add_blocked_range(text, uuid, date, date, time, time, text, uuid) from public;
grant execute on function admin_add_blocked_range(text, uuid, date, date, time, time, text, uuid) to anon, authenticated;

commit;

-- Should print: 0, true, true, true, true, 5
select
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('admin_reschedule_booking', 'admin_get_bookings', 'admin_get_bookings_in_range',
                        'admin_add_blocked_slot', 'admin_add_blocked_range', 'admin_remove_blocked_slot',
                        'admin_upsert_business_hours', 'admin_get_staff_hours_overrides',
                        'admin_upsert_staff_hours_override', 'admin_delete_staff_hours_override',
                        'admin_update_booking_status')
      and pg_get_functiondef(p.oid) like '%is_owner_pin%') as scheduling_still_owner_only,
  position('salon_day(p_date)' in pg_get_functiondef(
    'public.book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure)) > 0
    as bookings_follow_date_hours,
  has_function_privilege('anon', 'public.get_blocked_slots(date, date)', 'execute') as booking_page_sees_closed_times,
  has_function_privilege('anon', 'public.salon_set_date_hours(text, date, boolean, jsonb, text, uuid)', 'execute') as panel_can_set_a_date,
  not has_function_privilege('anon', 'public.salon_day(date)', 'execute') as helpers_private,
  (select count(*) from get_opening_hours(current_date, current_date) where date is null and not closed) as open_weekdays;
