-- 0099 - A colour already booked keeps its day's times (9 December 2026, asked
-- by the salon: "if I set it to 12-16 but someone had already put an
-- appointment at 11:00, keep the 11:00 / 15:00 rule").
--
--   * Until now, changing a day to 12 & 16 after a colour was booked at 11:00
--     left the day with no colour time at all (15:00 is not a 12 & 16 time,
--     and 12:00 / 16:00 clash with the 11:00 colour), and the 12:00 rules for
--     short work were used around an 11:00 colour.
--   * Now the first colour booked that day decides: at 11:00 or 15:00 the day
--     works as 11 & 15, at 12:00 or 16:00 as 12 & 16, whatever the colour
--     times say. A day with no colour booked follows the colour times as before.
--     The setting itself is not changed, so it applies again if the colour is
--     cancelled.
--   * Bridal and updos never count as the colour, as before. A stylist with no
--     colour times (everyone but Kani) is not touched.
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show two "true"; the second one tries the rules on made-up
-- appointments and undoes them again.

create or replace function colour_pattern(p_staff_id uuid, p_date date)
returns text language sql stable security definer set search_path = public as $$
  with chosen as (
    select coalesce(
      (select pattern from colour_pattern_date where staff_id = p_staff_id and date = p_date),
      (select pattern from colour_pattern_weekday where staff_id = p_staff_id and weekday = extract(dow from p_date)::int)) as p
  ), booked as (
    -- The day's first colour, at one of the four colour times.
    select case when b.start_time in (time '11:00', time '15:00') then '11-15' else '12-16' end as p
      from bookings b join services s on s.id = b.service_id
     where b.staff_id = p_staff_id and b.date = p_date and b.status <> 'cancelled'
       and (b.end_time - b.start_time) >= interval '240 minutes'
       and s.category not in ('Bridal', 'Special Occasions')
       and b.start_time = any(array['11:00', '12:00', '15:00', '16:00']::time[])
     order by b.start_time
     limit 1
  )
  select case when (select p from chosen) is null then null
              else coalesce((select p from booked), (select p from chosen)) end;
$$;

revoke all on function colour_pattern(uuid, date) from public, anon, authenticated;

-- ═══ TRIED ON MADE-UP APPOINTMENTS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0099() returns text language plpgsql as $$
declare
  v_bal uuid; v_kani uuid; v_hassan uuid; v_day date; v_tue date; v_thu date; v_empty date; v_res text := '';
begin
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_kani from staff where name like 'Kani%' limit 1;
  select id into v_hassan from staff where name like 'Hassan%' limit 1;

  -- A Tuesday, a Thursday and one more Thursday about seven weeks ahead with
  -- nothing for Kani and no colour times of their own.
  v_day := current_date + 45;
  while (v_tue is null or v_thu is null or v_empty is null) and v_day < current_date + 100 loop
    if extract(isodow from v_day) in (2, 4)
       and not exists (select 1 from bookings b where b.staff_id = v_kani and b.date = v_day and b.status <> 'cancelled')
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id = v_kani or s.staff_id is null))
       and not exists (select 1 from colour_pattern_date c where c.staff_id = v_kani and c.date = v_day)
       and not (select closed from salon_day(v_day)) then
      if extract(isodow from v_day) = 2 and v_tue is null then v_tue := v_day;
      elsif extract(isodow from v_day) = 4 and v_thu is null then v_thu := v_day;
      elsif extract(isodow from v_day) = 4 and v_empty is null then v_empty := v_day;
      end if;
    end if;
    v_day := v_day + 1;
  end loop;

  begin
    perform set_config('app.booking_notify', 'false', true);

    -- Tuesday: 11 & 15, a colour booked at 11:00, then the day changed to 12 & 16.
    insert into colour_pattern_date (staff_id, date, pattern) values (v_kani, v_tue, '11-15');
    begin perform book_appointment_core(v_bal, v_kani, v_tue, '11:00', 'Check 0099', 'kontroll@studioserena.no', '+4798765099', 'TEST BOOKING 0099', null, false, true, true); v_res := v_res || 'a:ok '; exception when others then v_res := v_res || 'a:no '; end;
    update colour_pattern_date set pattern = '12-16' where staff_id = v_kani and date = v_tue;
    -- b: the day still works as 11 & 15.
    v_res := v_res || case when colour_pattern(v_kani, v_tue) = '11-15' then 'b:ok ' else 'b:no ' end;
    -- c: 16:00 is not offered for the second colour...
    begin perform book_appointment_core(v_bal, v_kani, v_tue, '16:00', 'Check 0099', 'kontroll@studioserena.no', '+4798765099', 'TEST BOOKING 0099', null, false, true, true); v_res := v_res || 'c:ok '; exception when others then v_res := v_res || 'c:no '; end;
    -- d: ...15:00 is (before 0099 neither was).
    begin perform book_appointment_core(v_bal, v_kani, v_tue, '15:00', 'Check 0099', 'kontroll@studioserena.no', '+4798765099', 'TEST BOOKING 0099', null, false, true, true); v_res := v_res || 'd:ok '; exception when others then v_res := v_res || 'd:no '; end;

    -- Thursday the other way round: 12 & 16, a colour at 12:00, then changed to 11 & 15.
    insert into colour_pattern_date (staff_id, date, pattern) values (v_kani, v_thu, '12-16');
    begin perform book_appointment_core(v_bal, v_kani, v_thu, '12:00', 'Check 0099', 'kontroll@studioserena.no', '+4798765099', 'TEST BOOKING 0099', null, false, true, true); v_res := v_res || 'e:ok '; exception when others then v_res := v_res || 'e:no '; end;
    update colour_pattern_date set pattern = '11-15' where staff_id = v_kani and date = v_thu;
    v_res := v_res || case when colour_pattern(v_kani, v_thu) = '12-16' then 'f:ok ' else 'f:no ' end;
    begin perform book_appointment_core(v_bal, v_kani, v_thu, '16:00', 'Check 0099', 'kontroll@studioserena.no', '+4798765099', 'TEST BOOKING 0099', null, false, true, true); v_res := v_res || 'g:ok '; exception when others then v_res := v_res || 'g:no '; end;

    -- h: a day with nothing booked follows its colour times; i: Hassan has none.
    insert into colour_pattern_date (staff_id, date, pattern) values (v_kani, v_empty, '12-16');
    v_res := v_res || case when colour_pattern(v_kani, v_empty) = '12-16' then 'h:ok ' else 'h:no ' end;
    v_res := v_res || case when colour_pattern(v_hassan, v_empty) is null then 'i:ok ' else 'i:no ' end;

    raise exception 'UNDO_0099_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0099_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%order by b.start_time%' from pg_proc where proname = 'colour_pattern')   as booked_colour_decides,
  r = 'a:ok b:ok c:no d:ok e:ok f:ok g:ok h:ok i:ok'                                            as rules_tried_and_undone,
  r                                                                                              as details
from (select pg_temp.check_0099() as r) x;
