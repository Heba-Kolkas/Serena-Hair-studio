-- 0088 - Staff can book any appointment on a Saturday or Sunday, from the
-- panel only (5 December 2026, asked by the salon).
--
-- The salon is closed at weekends, so book_appointment_core refused every
-- weekend booking - from the panel too - as "Outside business hours", and
-- Hassan's services also as "This time is not available for this stylist"
-- (his fixed start times are set for Monday to Friday only).
--
-- Now, on a Saturday or Sunday, a booking made in the panel skips the opening
-- hours and the fixed start times: any service, any stylist, any time.
-- Clashes with other appointments and blocked time are still checked as on
-- any other day.
--
-- Online booking is unchanged: book_appointment still refuses weekends (0086),
-- and the page offers none. The panel is told apart by p_enforce_horizon,
-- which only the panel passes as false.
--
-- Safe to run once; a second run stops at the first change with "Could not
-- find the text to change" and changes nothing. The check at the bottom
-- should show two "true".

create or replace function pg_temp.patch_fn(p_fn regprocedure, p_from text, p_to text)
returns void language plpgsql as $$
declare v_def text := pg_get_functiondef(p_fn);
begin
  if position(p_from in v_def) = 0 then
    raise exception 'Could not find the text to change in %: %', p_fn, p_from;
  end if;
  execute replace(v_def, p_from, p_to);
end; $$;

-- A flag: this is a panel booking on a Saturday or Sunday.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'v_by_date boolean := false; v_win_start time; v_win_end time;',
  'v_by_date boolean := false; v_win_start time; v_win_end time; v_staff_weekend boolean := false;');
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'v_weekday := extract(dow from p_date);',
  'v_weekday := extract(dow from p_date); v_staff_weekend := not p_enforce_horizon and v_weekday in (0, 6);');

-- No fixed start times at weekends in the panel.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'if v_schedule_count > 0 then',
  'if v_schedule_count > 0 and not v_staff_weekend then');
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'elsif v_fixed_times is not null and not (p_start_time = any(v_fixed_times)) then',
  'elsif v_fixed_times is not null and not (p_start_time = any(v_fixed_times)) and not v_staff_weekend then');

-- No opening hours at weekends in the panel. (Each change has to leave a
-- whole, valid function behind, so this one changes a single line.)
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'raise exception ''Outside business hours'';',
  'if not v_staff_weekend then raise exception ''Outside business hours''; end if;');

-- ═══ CHECK ═══
select
  (select prosrc like '%v_staff_weekend := not p_enforce_horizon%'
     from pg_proc where proname = 'book_appointment_core')                as panel_weekends_open,
  (select prosrc like '%isodow from p_date) in (6, 7)%'
     from pg_proc where proname = 'book_appointment')                     as online_weekends_still_closed;
