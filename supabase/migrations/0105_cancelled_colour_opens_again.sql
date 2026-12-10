-- 0105 - A cancelled colour opens again, and the waiting list is told
-- (10 December 2026, the salon: "I want the people on the waiting list to get
-- an email of the appointments cancelled, make sure the rule goes back to how
-- it was according to the waitlist").
--
--   * Why nobody was emailed: Hassan takes a colour at 11:00 (or 15:00) and a
--     second client at 13:00 (or 17:00) while it processes. That pairing only
--     worked one way: a 13:00 client could be added beside a colour already
--     booked, but a colour could not be added beside a 13:00 client already
--     booked. So when a colour was cancelled and the 13:00 client stayed, the
--     colour time never opened again - not on the website, and not for the
--     waiting list, which only offers times that can really be booked.
--     Example: his 11:00 colour on Friday 11 December, cancelled this
--     morning, with a 13:00 client still booked.
--   * Now it works both ways, exactly as the day was before the cancellation:
--     a four-hour colour at 11:00 / 15:00 can go in beside a client already
--     booked at 13:00 / 17:00 (not beside an updo, bridal or consultation, and
--     anything else in the way still stops it).
--   * Nothing changes in the waiting list itself. Within 10 minutes of this
--     being run, the people waiting for that time are emailed, 3 at a time.
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show two "true"; the last one tries the rules on made-up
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
  -- 0105: ...and the other way round: his colour goes back in beside the client already there.
  'or (coalesce(v_allow_overlap, false)
            and v_category not in (''Bridal'', ''Special Occasions'')
            and (v_end_time - p_start_time) = interval ''240 minutes''
            and ((p_start_time = ''11:00'' and b.start_time = ''13:00'') or (p_start_time = ''15:00'' and b.start_time = ''17:00''))
            and (b.end_time - b.start_time) < interval ''240 minutes''
            and not exists (select 1 from services ps where ps.id = b.service_id
                             and ps.category in (''Bridal'', ''Special Occasions'', ''Consultation'')))
        or v_service_name = ''Consultation''');

-- ═══ TRIED ON MADE-UP APPOINTMENTS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0105() returns text language plpgsql as $$
declare
  v_bal uuid; v_wb uuid; v_hassan uuid; v_day date; v_d1 date; v_d2 date; v_bk bookings; v_res text := '';
begin
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_wb from services where name = 'Wash + Blowdry';
  select id into v_hassan from staff where name like 'Hassan%' limit 1;

  -- Two weekdays about seven weeks ahead with nothing for Hassan.
  v_day := current_date + 45;
  while (v_d1 is null or v_d2 is null) and v_day < current_date + 120 loop
    if extract(isodow from v_day) < 6
       and not exists (select 1 from bookings b where b.staff_id = v_hassan and b.date = v_day and b.status <> 'cancelled')
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id = v_hassan or s.staff_id is null))
       and not (select closed from salon_day(v_day)) then
      if v_d1 is null then v_d1 := v_day; else v_d2 := v_day; end if;
    end if;
    v_day := v_day + 1;
  end loop;

  begin
    perform set_config('app.booking_notify', 'false', true);

    -- Day 1: a client at 13:00 is already booked.
    perform book_appointment_core(v_wb, v_hassan, v_d1, '13:00', 'Check 0105', 'kontroll@studioserena.no', '+4798765105', 'TEST BOOKING 0105', null, true, false, true);
    -- a: a colour at 11:00 can now be booked online beside it.
    begin
      v_bk := book_appointment_core(v_bal, v_hassan, v_d1, '11:00', 'Check 0105', 'kontroll@studioserena.no', '+4798765105', 'TEST BOOKING 0105', null, false, true, true);
      v_res := v_res || 'a:ok ';
    exception when others then v_res := v_res || 'a:no (' || sqlerrm || ') '; end;
    -- b: that colour is cancelled - the waiting list can be offered 11:00 again.
    if v_bk.id is not null then
      update bookings set status = 'cancelled', cancelled_at = now() where id = v_bk.id;
    end if;
    v_res := v_res || case when waitlist_slot_fits(v_bal, v_hassan, v_d1, '11:00') then 'b:ok ' else 'b:no ' end;

    -- Day 2: a client at 17:00, and one at 12:00.
    perform book_appointment_core(v_wb, v_hassan, v_d2, '17:00', 'Check 0105', 'kontroll@studioserena.no', '+4798765105', 'TEST BOOKING 0105', null, true, false, true);
    -- (12:00 is none of his times, so it is put straight in, as the panel can.)
    insert into bookings (service_id, staff_id, customer_name, customer_email, customer_phone, date, start_time, end_time, notes, status)
    values (v_wb, v_hassan, 'Check 0105', 'kontroll@studioserena.no', '+4798765105', v_d2, '12:00', '13:00', 'TEST BOOKING 0105', 'confirmed');
    -- c: the 15:00 colour goes in beside the 17:00 client.
    begin perform book_appointment_core(v_bal, v_hassan, v_d2, '15:00', 'Check 0105', 'kontroll@studioserena.no', '+4798765105', 'TEST BOOKING 0105', null, false, true, true); v_res := v_res || 'c:ok '; exception when others then v_res := v_res || 'c:no (' || sqlerrm || ') '; end;
    -- d: but the 12:00 client still stops an 11:00 colour.
    begin perform book_appointment_core(v_bal, v_hassan, v_d2, '11:00', 'Check 0105', 'kontroll@studioserena.no', '+4798765105', 'TEST BOOKING 0105', null, false, true, true); v_res := v_res || 'd:ok '; exception when others then v_res := v_res || 'd:no '; end;

    raise exception 'UNDO_0105_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0105_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%(p_start_time = ''11:00'' and b.start_time = ''13:00'')%' from pg_proc where proname = 'book_appointment_core') as colour_goes_back_in,
  r = 'a:ok b:ok c:ok d:no'                                                                                                          as rules_tried_and_undone,
  r                                                                                                                                  as details
from (select pg_temp.check_0105() as r) x;
