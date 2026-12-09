-- 0102 - The rest of the consultation fixes (9 December 2026, the salon: "fix
-- all the consultation bugs"), after 0101.
--
--   * Two consultations at the same time. A new consultation was let past
--     every other appointment, other consultations included, so two clients
--     could be booked for 12:00 and 12:05 with the same stylist. Now a
--     consultation cannot overlap another consultation, and cannot start at
--     the same minute as another appointment.
--   * A consultation opened odd times for Hassan. When his morning is partly
--     booked, the rest of it up to 15:00 opens for short services, counted on
--     from where that booking ends. A consultation counted as such a booking,
--     so a lone consultation at 11:30 opened 11:40, 13:40 ... Now only real
--     appointments do that.
--   * (Also on the website: a consultation no longer counts as "work" when
--     the website decides which times to show first, or whether a colour can
--     still fit in the day.)
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show three "true"; the last one tries the rules on made-up
-- appointments and undoes them again.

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

-- 1. Not at the same time as another consultation, nor at another appointment's start.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'please pick one of the times shown'';',
  'please pick one of the times shown'';
    end if;
    -- 0102: one consultation at a time, and never at the minute another appointment starts.
    if not p_allow_overlap and exists (
      select 1 from bookings b join services sc on sc.id = b.service_id
      where b.staff_id = p_staff_id and b.date = p_date and b.status <> ''cancelled''
        and (b.status <> ''pending'' or b.hold_expires_at is null or b.hold_expires_at > now())
        and ((sc.category = ''Consultation'' and b.start_time < v_end_time and b.end_time > p_start_time)
             or b.start_time = p_start_time)
    ) then
      raise exception ''That time is already taken - please pick another'';');

-- 2. Hassan's morning: only a real appointment opens the rest of it.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'and b.status <> ''cancelled'' and not sv5.daily_limited',
  'and b.status <> ''cancelled'' and not sv5.daily_limited and sv5.category <> ''Consultation''');

-- ═══ TRIED ON MADE-UP APPOINTMENTS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0102() returns text language plpgsql as $$
declare
  v_bal uuid; v_con uuid; v_ff uuid; v_kani uuid; v_hassan uuid; v_day date; v_thu date; v_wed date; v_res text := '';
begin
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_con from services where name = 'Consultation';
  select id into v_ff from services where name = 'Face Framing Highlights';
  select id into v_kani from staff where name like 'Kani%' limit 1;
  select id into v_hassan from staff where name like 'Hassan%' limit 1;

  -- A Thursday (Kani) and a Wednesday (Hassan) about seven weeks ahead, empty.
  v_day := current_date + 45;
  while (v_thu is null or v_wed is null) and v_day < current_date + 110 loop
    if not (select closed from salon_day(v_day))
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id in (v_kani, v_hassan) or s.staff_id is null)) then
      if extract(isodow from v_day) = 4 and v_thu is null
         and not exists (select 1 from bookings b where b.staff_id = v_kani and b.date = v_day and b.status <> 'cancelled')
         and not exists (select 1 from colour_pattern_date c where c.staff_id = v_kani and c.date = v_day) then
        v_thu := v_day;
      elsif extract(isodow from v_day) = 3 and v_wed is null
         and not exists (select 1 from bookings b where b.staff_id = v_hassan and b.date = v_day and b.status <> 'cancelled') then
        v_wed := v_day;
      end if;
    end if;
    v_day := v_day + 1;
  end loop;

  begin
    perform set_config('app.booking_notify', 'false', true);
    insert into colour_pattern_date (staff_id, date, pattern) values (v_kani, v_thu, '11-15');

    -- Kani: a colour at 11:00, then consultations inside it, booked online.
    perform book_appointment_core(v_bal, v_kani, v_thu, '11:00', 'Check 0102', 'kontroll@studioserena.no', '+4798765102', 'TEST BOOKING 0102', null, false, true, true);
    begin perform book_appointment_core(v_con, v_kani, v_thu, '12:00', 'Check 0102', 'kontroll@studioserena.no', '+4798765102', 'TEST BOOKING 0102', null, false, true, true); v_res := v_res || 'a:ok '; exception when others then v_res := v_res || 'a:no '; end;
    -- b: a second one at 12:05 overlaps the first - refused.
    begin perform book_appointment_core(v_con, v_kani, v_thu, '12:05', 'Check 0102', 'kontroll@studioserena.no', '+4798765102', 'TEST BOOKING 0102', null, false, true, true); v_res := v_res || 'b:ok '; exception when others then v_res := v_res || 'b:no '; end;
    -- c: at 12:30 it does not - fine.
    begin perform book_appointment_core(v_con, v_kani, v_thu, '12:30', 'Check 0102', 'kontroll@studioserena.no', '+4798765102', 'TEST BOOKING 0102', null, false, true, true); v_res := v_res || 'c:ok '; exception when others then v_res := v_res || 'c:no '; end;

    -- Hassan: a consultation on its own at 11:30, put in by the salon.
    perform book_appointment_core(v_con, v_hassan, v_wed, '11:30', 'Check 0102', 'kontroll@studioserena.no', '+4798765102', 'TEST BOOKING 0102', null, true, false, true);
    -- d: it no longer opens 11:40 for Face Framing...
    begin perform book_appointment_core(v_ff, v_hassan, v_wed, '11:40', 'Check 0102', 'kontroll@studioserena.no', '+4798765102', 'TEST BOOKING 0102', null, false, true, true); v_res := v_res || 'd:ok '; exception when others then v_res := v_res || 'd:no '; end;
    -- e: ...and his 13:00 is still there.
    begin perform book_appointment_core(v_ff, v_hassan, v_wed, '13:00', 'Check 0102', 'kontroll@studioserena.no', '+4798765102', 'TEST BOOKING 0102', null, false, true, true); v_res := v_res || 'e:ok '; exception when others then v_res := v_res || 'e:no (' || sqlerrm || ') '; end;

    raise exception 'UNDO_0102_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0102_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%0102: one consultation at a time%' from pg_proc where proname = 'book_appointment_core')                     as one_consultation_at_a_time,
  (select prosrc like '%not sv5.daily_limited and sv5.category <> ''Consultation''%' from pg_proc where proname = 'book_appointment_core') as consultation_opens_no_times,
  r = 'a:ok b:no c:ok d:no e:ok'                                                                                                       as rules_tried_and_undone,
  r                                                                                                                                    as details
from (select pg_temp.check_0102() as r) x;
