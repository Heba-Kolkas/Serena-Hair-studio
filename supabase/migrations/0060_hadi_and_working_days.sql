-- ── HADI, AND STYLISTS WHO CHOOSE THEIR OWN DAYS ──
-- Everyone else works the salon's opening hours and blocks out the time they
-- are away. Hadi works the other way round: he is not bookable at all except
-- on the days and hours he opens, which he enters himself in the staff panel
-- a month at a time. One opening per day (a start and an end).

alter table staff add column if not exists works_by_date boolean not null default false;

create table if not exists staff_working_days (
  staff_id   uuid not null references staff(id) on delete cascade,
  date       date not null,
  start_time time not null,
  end_time   time not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references staff(id) on delete set null,
  primary key (staff_id, date),
  constraint staff_working_days_order check (end_time > start_time)
);

alter table staff_working_days enable row level security;
-- Public read, like blocked_slots: the booking page needs to know which days
-- he works to offer them. It says nothing about any client.
do $$ begin
  if not exists (select 1 from pg_policies where tablename = 'staff_working_days' and policyname = 'public read staff_working_days') then
    create policy "public read staff_working_days" on staff_working_days for select using (true);
  end if;
end $$;
-- ── SETTING DAYS ──
-- Staff PIN, as with blocking time: whoever holds the panel can do it, and the
-- row records who (updated_by) and when. An appointment already booked must still fit in
-- the new hours, so a day can't be shortened or removed out from under one.
create or replace function staff_set_working_days(
  p_pin text, p_staff_id uuid, p_dates date[], p_start time, p_end time,
  p_actor_staff_id uuid default null
) returns int language plpgsql security definer set search_path = public as $$
declare v_clash text; v_n int; v_today date := (now() at time zone 'Europe/Oslo')::date;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if p_dates is null or coalesce(array_length(p_dates, 1), 0) = 0 then
    raise exception 'Pick at least one day';
  end if;
  if p_start is null or p_end is null or p_end <= p_start then
    raise exception 'The end time has to be after the start time';
  end if;
  if not exists (select 1 from staff where id = p_staff_id and works_by_date) then
    raise exception 'This stylist works the salon''s opening hours, not days of their own';
  end if;
  if exists (select 1 from unnest(p_dates) d where d < v_today) then
    raise exception 'One of those days has already passed';
  end if;

  select string_agg(distinct to_char(b.date, 'DD.MM'), ', ') into v_clash
    from bookings b
   where b.staff_id = p_staff_id and b.date = any(p_dates)
     and b.status <> 'cancelled'
     and (b.start_time < p_start or b.end_time > p_end);
  if v_clash is not null then
    raise exception 'There are appointments outside those hours on % - move them first', v_clash;
  end if;

  insert into staff_working_days (staff_id, date, start_time, end_time, updated_at, updated_by)
  select p_staff_id, d, p_start, p_end, now(), p_actor_staff_id
    from (select distinct unnest(p_dates) as d) x
  on conflict (staff_id, date) do update
    set start_time = excluded.start_time, end_time = excluded.end_time,
        updated_at = now(), updated_by = excluded.updated_by;
  get diagnostics v_n = row_count;

  return v_n;
end; $$;
grant execute on function staff_set_working_days to anon;

create or replace function staff_clear_working_days(
  p_pin text, p_staff_id uuid, p_dates date[], p_actor_staff_id uuid default null
) returns int language plpgsql security definer set search_path = public as $$
declare v_clash text; v_n int; v_today date := (now() at time zone 'Europe/Oslo')::date;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if p_dates is null or coalesce(array_length(p_dates, 1), 0) = 0 then
    raise exception 'Pick at least one day';
  end if;
  if exists (select 1 from unnest(p_dates) d where d < v_today) then
    raise exception 'One of those days has already passed';
  end if;

  select string_agg(distinct to_char(b.date, 'DD.MM'), ', ') into v_clash
    from bookings b
   where b.staff_id = p_staff_id and b.date = any(p_dates) and b.status <> 'cancelled';
  if v_clash is not null then
    raise exception 'There are appointments on % - move or cancel them first', v_clash;
  end if;

  delete from staff_working_days where staff_id = p_staff_id and date = any(p_dates);
  get diagnostics v_n = row_count;
  return v_n;
end; $$;
grant execute on function staff_clear_working_days to anon;

-- ── ENFORCED WHEN BOOKING ──
-- Patched into the live book_appointment_core rather than restated: the
-- function has been rewritten by several migrations since 0005d, and
-- re-typing 15KB of it to add one rule is how a different rule gets lost.
-- For a works-by-date stylist that day's hours replace the opening hours -
-- also on a day the salon is otherwise closed. Online (p_enforce_horizon), a
-- day he has not opened is refused; a booking made by hand in the staff panel
-- keeps the latitude it has elsewhere and falls back to opening hours.
do $patch$
declare
  d text;
  v_decl_old text := E'  v_colour_hold_over boolean := false;\nbegin';
  v_decl_new text := E'  v_colour_hold_over boolean := false;\n  v_by_date boolean := false; v_win_start time; v_win_end time;\nbegin';
  v_rule_at  text := E'  if v_closed or v_open is null or p_start_time < v_open\n';
  v_rule     text := E'  -- ── STYLISTS WHO CHOOSE THEIR OWN DAYS (0060) ──\n'
    || E'  select coalesce(works_by_date, false) into v_by_date from staff where id = p_staff_id;\n'
    || E'  if v_by_date then\n'
    || E'    select w.start_time, w.end_time into v_win_start, v_win_end\n'
    || E'      from staff_working_days w where w.staff_id = p_staff_id and w.date = p_date;\n'
    || E'    if v_win_start is not null then\n'
    || E'      v_open := v_win_start; v_close := v_win_end; v_closed := false;\n'
    || E'    elsif p_enforce_horizon then\n'
    || E'      raise exception ''This stylist is not working that day'';\n'
    || E'    end if;\n'
    || E'  end if;\n\n';
begin
  select pg_get_functiondef('public.book_appointment_core(uuid,uuid,date,time,text,text,text,text,uuid[],boolean,boolean,boolean)'::regprocedure)
    into d;
  if position('STYLISTS WHO CHOOSE THEIR OWN DAYS' in d) > 0 then
    return; -- already applied
  end if;
  if (length(d) - length(replace(d, v_decl_old, ''))) / length(v_decl_old) <> 1 then
    raise exception 'book_appointment_core: declaration anchor not found exactly once';
  end if;
  if (length(d) - length(replace(d, v_rule_at, ''))) / length(v_rule_at) <> 1 then
    raise exception 'book_appointment_core: opening-hours check not found exactly once';
  end if;
  d := replace(d, v_decl_old, v_decl_new);
  d := replace(d, v_rule_at, v_rule || v_rule_at);
  execute d;
end
$patch$;

-- ── HADI ──
-- Third in the team list, after Hassan and Kani; everyone after him moves
-- down one. No photo yet - the card shows his initial until one is added.
update staff set sort_order = sort_order + 1
 where sort_order >= 3 and not exists (select 1 from staff where name = 'Hadi Z.');

insert into staff (name, role, role_no, bio, bio_no, photo_url, instagram,
                   bookable, active, sort_order, works_by_date)
select 'Hadi Z.', 'Senior Stylist', 'Seniorstylist',
       '20 years of experience. A talented stylist in colour, haircuts, toners and blow-dries.',
       '20 års erfaring. En talentfull stylist innen farge, klipp, toning og føning.',
       null, null, true, true, 3, true
 where not exists (select 1 from staff where name = 'Hadi Z.');

-- One Color (root touch-up and all-over colour), Toner, every haircut and
-- every blow-dry. By name, because ids differ between databases.
insert into staff_services (staff_id, service_id)
select st.id, sv.id
  from staff st
  join services sv on sv.name in (
    'Root Touch-Up', 'All-Over Color', 'Toner',
    'Haircut + Blowdry (without wash)', 'Haircut + Wash + Blowdry',
    'Haircut + Wash + Blowdry + Styling', 'Haircut + Wash + Mask + Blowdry',
    'Blowdry / Light Styling', 'Wash + Blowdry', 'Wash + Blowdry + Wavy Styling')
 where st.name = 'Hadi Z.'
on conflict do nothing;
