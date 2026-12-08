-- 0094 - New service: Face Framing Highlights (8 December 2026, asked by the
-- salon).
--
--   * 2 hours, 1,000-1,500 NOK, under Balayage & Highlights after the foils.
--     Norwegian name "Face framing-striper".
--   * Hassan and Kani do it; Hadi does not.
--   * Hassan: weekdays at 13:00 and 17:00 only (the same times as his Root
--     Touch-Up and Toner, so it also fits beside his 11:00 / 15:00 colour).
--   * Kani: one of her shorter appointments, with all her usual day rules (from
--     12:00, finished by 15:00 or started after it on an uncoloured day, at
--     most two shorter appointments a day, colours only on Tue/Thu until 3 days
--     before).
--   * Add-ons: Haircut (+500), Toner (from +1,250), Grey Coverage (+1,000).
--     The appointment stays 2 hours with them.
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show four "true"; the last one books made-up appointments and undoes
-- them again.

do $$
declare v_id uuid; v_hassan uuid; v_kani uuid;
begin
  select id into v_hassan from staff where name like 'Hassan%' limit 1;
  select id into v_kani from staff where name like 'Kani%' limit 1;
  select id into v_id from services where name = 'Face Framing Highlights';
  if v_id is null then
    insert into services (name, name_no, category, price_from, price_to, price_is_from, duration_minutes,
                          daily_limited, image_url, color, featured, active, sort_order)
    values ('Face Framing Highlights', 'Face framing-striper', 'Balayage & Highlights', 1000, 1500, false, 120,
            false, './html/Pics/Covers/balayage-and-highlights.jpeg', '#f472b6', false, true, 4)
    returning id into v_id;
  end if;

  insert into staff_services (staff_id, service_id)
  select s, v_id from unnest(array[v_hassan, v_kani]) s
   where not exists (select 1 from staff_services x where x.staff_id = s and x.service_id = v_id);

  -- Haircut (500), Grey Coverage, Toner.
  insert into service_addons (service_id, addon_id, sort_order)
  select v_id, a.id, a.sort_order from addons a
   where a.id in ('5077316f-bf07-4886-8ffd-ee7bfb6c6280', '651b2cc0-f474-4949-a0f5-2cf5d7375978', '6e303171-be66-4465-91b1-f08f34272fa1')
     and not exists (select 1 from service_addons x where x.service_id = v_id and x.addon_id = a.id);

  -- Hassan: 13:00 and 17:00, Monday to Friday.
  insert into staff_service_schedule (staff_id, service_id, weekday, start_time)
  select v_hassan, v_id, wd, t
    from generate_series(1, 5) wd, unnest(array[time '13:00', time '17:00']) t
   where not exists (select 1 from staff_service_schedule x
                      where x.staff_id = v_hassan and x.service_id = v_id and x.weekday = wd and x.start_time = t);
end $$;

-- ═══ TRIED ON MADE-UP BOOKINGS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0094() returns text language plpgsql as $$
declare
  v_ff uuid; v_bal uuid; v_hassan uuid; v_kani uuid; v_hadi uuid; v_res text := ''; v_day date;
  v_wed date; v_thu date;
begin
  select id into v_ff from services where name = 'Face Framing Highlights';
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_hassan from staff where name like 'Hassan%' limit 1;
  select id into v_kani from staff where name like 'Kani%' limit 1;
  select id into v_hadi from staff where name like 'Hadi%' limit 1;

  -- A Wednesday and a Thursday about seven weeks ahead with nothing for
  -- Hassan or Kani.
  v_day := current_date + 45;
  while (v_wed is null or v_thu is null) and v_day < current_date + 85 loop
    if extract(isodow from v_day) in (3, 4)
       and not exists (select 1 from bookings b where b.staff_id in (v_hassan, v_kani) and b.date = v_day and b.status <> 'cancelled')
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id in (v_hassan, v_kani) or s.staff_id is null))
       and not exists (select 1 from colour_pattern_date c where c.staff_id = v_kani and c.date = v_day)
       and not (select closed from salon_day(v_day)) then
      if extract(isodow from v_day) = 3 and v_wed is null then v_wed := v_day; end if;
      if extract(isodow from v_day) = 4 and v_thu is null then v_thu := v_day; end if;
    end if;
    v_day := v_day + 1;
  end loop;

  begin
    perform set_config('app.booking_notify', 'false', true);
    insert into colour_pattern_date (staff_id, date, pattern) values (v_kani, v_wed, '11-15');

    -- Hassan: 12:00 no, 13:00 yes (Wednesday); beside his 11:00 colour at 13:00 yes (Thursday).
    begin perform book_appointment_core(v_ff, v_hassan, v_wed, '12:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0094', null, false, true, true); v_res := v_res || 'a:ok '; exception when others then v_res := v_res || 'a:no '; end;
    begin perform book_appointment_core(v_ff, v_hassan, v_wed, '13:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0094', null, false, true, true); v_res := v_res || 'b:ok '; exception when others then v_res := v_res || 'b:no '; end;
    begin perform book_appointment_core(v_bal, v_hassan, v_thu, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0094', null, false, true, true); v_res := v_res || 'c:ok '; exception when others then v_res := v_res || 'c:no '; end;
    begin perform book_appointment_core(v_ff, v_hassan, v_thu, '13:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0094', null, false, true, true); v_res := v_res || 'd:ok '; exception when others then v_res := v_res || 'd:no '; end;
    -- Kani (Wednesday, 11 & 15, nothing booked): 11:00 no, 12:00 yes.
    begin perform book_appointment_core(v_ff, v_kani, v_wed, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0094', null, false, true, true); v_res := v_res || 'e:ok '; exception when others then v_res := v_res || 'e:no '; end;
    begin perform book_appointment_core(v_ff, v_kani, v_wed, '12:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0094', null, false, true, true); v_res := v_res || 'f:ok '; exception when others then v_res := v_res || 'f:no '; end;
    -- Hadi does not do it.
    begin perform book_appointment_core(v_ff, v_hadi, v_wed, '13:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0094', null, false, true, true); v_res := v_res || 'g:ok '; exception when others then v_res := v_res || 'g:no '; end;

    raise exception 'UNDO_0094_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0094_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  exists (select 1 from services where name = 'Face Framing Highlights' and duration_minutes = 120 and active)  as service_added,
  (select string_agg(st.name, ', ' order by st.name) from staff_services ss join staff st on st.id = ss.staff_id
     join services s on s.id = ss.service_id where s.name = 'Face Framing Highlights') like 'Hassan%, Kani%'   as hassan_and_kani_only,
  (select count(*) from service_addons sa join services s on s.id = sa.service_id where s.name = 'Face Framing Highlights') = 3
  and (select count(*) from staff_service_schedule x join services s on s.id = x.service_id where s.name = 'Face Framing Highlights') = 10
                                                                                                                 as addons_and_hassan_times,
  r = 'a:no b:ok c:ok d:ok e:no f:ok g:no'                                                                       as rules_tried_and_undone,
  r                                                                                                              as details
from (select pg_temp.check_0094() as r) x;
