-- 0103 - After an updo, the rest of Hassan's morning is open (9 December 2026,
-- the salon: "only if updos are booked, treat it as short services without
-- overlap until 15:00").
--
--   * Hassan takes short services at 13:00 and 17:00. An updo at 11:00 is over
--     at 12:30, so 12:30 - 13:00 (and often 14:00 - 15:00) sat empty.
--   * Now, ONLY when an updo is booked that day, the time from its end up to
--     15:00 works like ordinary short appointments, one after the other with
--     no overlap: for an hour's service 12:30 and 13:30 (and 14:00, which
--     ends at 15:00). His 17:00 stays as it is.
--   * Nothing else opens his morning - not a haircut, not a consultation.
--     Updos and bridal never use these times themselves.
--   * This was meant to work before, for any booking, but never did: it
--     compared against the opening hour before the opening hour was known, so
--     it never found anything. That check is gone; an updo is always in his
--     morning anyway.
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

-- 1. Only an updo opens the rest of the morning.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'and b.end_time > v_open and b.end_time <= v_gap_boundary;',
  'and b.end_time <= v_gap_boundary
          -- 0103: only an updo opens the rest of his morning.
          and sv5.category = ''Special Occasions'';');

-- 2. ...and only for short services, not for another updo or bridal.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
  'if not (v_morning_end is not null',
  'if not (v_morning_end is not null and v_category not in (''Bridal'', ''Special Occasions'')');

-- ═══ TRIED ON MADE-UP APPOINTMENTS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0103() returns text language plpgsql as $$
declare
  v_updo uuid; v_wb uuid; v_toner uuid; v_hassan uuid; v_day date; v_d1 date; v_d2 date; v_res text := '';
begin
  select id into v_updo from services where name = 'Full Updo';
  select id into v_wb from services where name = 'Wash + Blowdry';
  select id into v_toner from services where name = 'Toner';
  select id into v_hassan from staff where name like 'Hassan%' limit 1;

  -- Two Wednesdays about seven weeks ahead with nothing for Hassan.
  v_day := current_date + 45;
  while (v_d1 is null or v_d2 is null) and v_day < current_date + 120 loop
    if extract(isodow from v_day) = 3
       and not exists (select 1 from bookings b where b.staff_id = v_hassan and b.date = v_day and b.status <> 'cancelled')
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id = v_hassan or s.staff_id is null))
       and not (select closed from salon_day(v_day)) then
      if v_d1 is null then v_d1 := v_day; else v_d2 := v_day; end if;
    end if;
    v_day := v_day + 1;
  end loop;

  begin
    perform set_config('app.booking_notify', 'false', true);

    -- Wednesday 1: an updo at 11:00 (over at 12:30), booked online.
    perform book_appointment_core(v_updo, v_hassan, v_d1, '11:00', 'Check 0103', 'kontroll@studioserena.no', '+4798765103', 'TEST BOOKING 0103', null, false, true, true);
    -- a: an hour's blowdry at 13:30 (one hour after 12:30) - now fine.
    begin perform book_appointment_core(v_wb, v_hassan, v_d1, '13:30', 'Check 0103', 'kontroll@studioserena.no', '+4798765103', 'TEST BOOKING 0103', null, false, true, true); v_res := v_res || 'a:ok '; exception when others then v_res := v_res || 'a:no (' || sqlerrm || ') '; end;
    -- b: a toner at 12:45 does not follow on from 12:30 - refused.
    begin perform book_appointment_core(v_toner, v_hassan, v_d1, '12:45', 'Check 0103', 'kontroll@studioserena.no', '+4798765103', 'TEST BOOKING 0103', null, false, true, true); v_res := v_res || 'b:ok '; exception when others then v_res := v_res || 'b:no '; end;
    -- c: a toner at 12:30, straight after the updo - fine.
    begin perform book_appointment_core(v_toner, v_hassan, v_d1, '12:30', 'Check 0103', 'kontroll@studioserena.no', '+4798765103', 'TEST BOOKING 0103', null, false, true, true); v_res := v_res || 'c:ok '; exception when others then v_res := v_res || 'c:no (' || sqlerrm || ') '; end;
    -- d: his 17:00 is still there.
    begin perform book_appointment_core(v_wb, v_hassan, v_d1, '17:00', 'Check 0103', 'kontroll@studioserena.no', '+4798765103', 'TEST BOOKING 0103', null, false, true, true); v_res := v_res || 'd:ok '; exception when others then v_res := v_res || 'd:no (' || sqlerrm || ') '; end;

    -- Wednesday 2: no updo, only a blowdry at 13:00.
    perform book_appointment_core(v_wb, v_hassan, v_d2, '13:00', 'Check 0103', 'kontroll@studioserena.no', '+4798765103', 'TEST BOOKING 0103', null, false, true, true);
    -- e: that does not open 14:00 - refused.
    begin perform book_appointment_core(v_toner, v_hassan, v_d2, '14:00', 'Check 0103', 'kontroll@studioserena.no', '+4798765103', 'TEST BOOKING 0103', null, false, true, true); v_res := v_res || 'e:ok '; exception when others then v_res := v_res || 'e:no '; end;

    raise exception 'UNDO_0103_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0103_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%0103: only an updo opens the rest of his morning%' from pg_proc where proname = 'book_appointment_core')                           as only_an_updo_opens_it,
  (select prosrc like '%v_morning_end is not null and v_category not in (''Bridal'', ''Special Occasions'')%' from pg_proc where proname = 'book_appointment_core') as short_services_only,
  r = 'a:ok b:no c:ok d:ok e:no'                                                                                                                               as rules_tried_and_undone,
  r                                                                                                                                                            as details
from (select pg_temp.check_0103() as r) x;
