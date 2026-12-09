-- 0101 - A consultation already booked no longer blocks the appointment it
-- sits in (9 December 2026, the salon: "why does 10 December for Kani show
-- fully booked for balayage?").
--
--   * Consultations are seen while the stylist is already with a client
--     (0092). A new consultation may go inside an appointment, but an
--     appointment could not be booked around a consultation that was there
--     first. On 10 December Kani has a colour at 11:00 and a consultation at
--     16:45, so her second colour at 15:00 (to 19:00) was refused, and the
--     day showed as fully booked.
--   * Now a consultation that would sit inside the new appointment the same
--     way a new one must (starting 30 minutes or more after it begins, and
--     over by its end) does not stand in the way. Anything else still does:
--     a consultation 10 minutes into it, or one sticking out past its end.
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show two "true"; the second one tries the rule on made-up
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

select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'or v_service_name = ''Consultation''',
  'or v_service_name = ''Consultation''
        -- 0101: a consultation already there sits inside the new appointment.
        or (exists (select 1 from services cs where cs.id = b.service_id and cs.category = ''Consultation'')
            and b.start_time >= p_start_time + interval ''30 minutes'' and b.end_time <= v_end_time)');

-- ═══ TRIED ON MADE-UP APPOINTMENTS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0101() returns text language plpgsql as $$
declare
  v_bal uuid; v_con uuid; v_kani uuid; v_day date; v_t1 date; v_t2 date; v_res text := '';
begin
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_con from services where name = 'Consultation';
  select id into v_kani from staff where name like 'Kani%' limit 1;

  -- Two Thursdays about seven weeks ahead with nothing for Kani.
  v_day := current_date + 45;
  while (v_t1 is null or v_t2 is null) and v_day < current_date + 110 loop
    if extract(isodow from v_day) = 4
       and not exists (select 1 from bookings b where b.staff_id = v_kani and b.date = v_day and b.status <> 'cancelled')
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id = v_kani or s.staff_id is null))
       and not exists (select 1 from colour_pattern_date c where c.staff_id = v_kani and c.date = v_day)
       and not (select closed from salon_day(v_day)) then
      if v_t1 is null then v_t1 := v_day; else v_t2 := v_day; end if;
    end if;
    v_day := v_day + 1;
  end loop;

  begin
    perform set_config('app.booking_notify', 'false', true);
    insert into colour_pattern_date (staff_id, date, pattern) values (v_kani, v_t1, '11-15'), (v_kani, v_t2, '11-15');

    -- Thursday 1, as on 10 December: a colour at 11:00 and a consultation at
    -- 16:45 put in by the salon.
    perform book_appointment_core(v_bal, v_kani, v_t1, '11:00', 'Check 0101', 'kontroll@studioserena.no', '+4798765101', 'TEST BOOKING 0101', null, false, true, true);
    perform book_appointment_core(v_con, v_kani, v_t1, '16:45', 'Check 0101', 'kontroll@studioserena.no', '+4798765101', 'TEST BOOKING 0101', null, true, false, true);
    -- a: the second colour at 15:00 can be booked online now.
    begin perform book_appointment_core(v_bal, v_kani, v_t1, '15:00', 'Check 0101', 'kontroll@studioserena.no', '+4798765101', 'TEST BOOKING 0101', null, false, true, true); v_res := v_res || 'a:ok '; exception when others then v_res := v_res || 'a:no (' || sqlerrm || ') '; end;

    -- Thursday 2: a consultation at 15:10, only ten minutes into a 15:00 colour.
    perform book_appointment_core(v_bal, v_kani, v_t2, '11:00', 'Check 0101', 'kontroll@studioserena.no', '+4798765101', 'TEST BOOKING 0101', null, false, true, true);
    perform book_appointment_core(v_con, v_kani, v_t2, '15:10', 'Check 0101', 'kontroll@studioserena.no', '+4798765101', 'TEST BOOKING 0101', null, true, false, true);
    -- b: still refused.
    begin perform book_appointment_core(v_bal, v_kani, v_t2, '15:00', 'Check 0101', 'kontroll@studioserena.no', '+4798765101', 'TEST BOOKING 0101', null, false, true, true); v_res := v_res || 'b:ok '; exception when others then v_res := v_res || 'b:no '; end;

    raise exception 'UNDO_0101_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0101_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%0101: a consultation already there%' from pg_proc where proname = 'book_appointment_core') as consultation_never_blocks,
  r = 'a:ok b:no'                                                                                                    as rule_tried_and_undone,
  r                                                                                                                  as details
from (select pg_temp.check_0101() as r) x;
