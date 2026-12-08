-- 0092 - Consultations only inside appointments, later cancellations in the
-- 20:00 report, and "new today" in the panel (8 December 2026, asked by the
-- salon).
--
-- CONSULTATIONS: "booked only when the stylist already has other
-- appointments, at the times there is an appointment, not when free - if she
-- has only a balayage, people can book within those 4 hours".
-- 1. A consultation booked online must sit inside another appointment of the
--    same stylist that day: starting at least 30 minutes after it starts (the
--    client is being greeted and started then) and finished by the time it
--    ends. A day with nothing booked has no consultation times. Bookings made
--    in the panel (staff_book_manual) are not limited by this.
-- 2. A consultation takes no place of its own, so the day rules for shorter
--    work no longer apply to it: it can go inside a colour on Kani's
--    colour-only days (Tue/Thu), and it no longer counts as one of her
--    shorter appointments of the day (Mon/Wed/Fri: at most 2).
--
-- 3. CANCELLATIONS: "the report is sent one time, but if someone cancels
--    within the week I get an email quickly". A cancellation for an
--    appointment in the next 7 days is still emailed the moment it happens
--    (late cancellations always are). One further ahead waits for the 20:00
--    report, with the day's new bookings and changes. A booking made and
--    cancelled again before the report is in neither.
--
-- 4. NEW TODAY: staff_new_today lists the appointments booked today (Oslo
--    time), online or in the panel, for the button in the panel's top bar.
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show five "true"; the last one tries the new rules on made-up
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

-- 1. Only inside an appointment already booked.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
$p$raise exception 'This stylist already has 4 consultations booked today';$p$,
$p$raise exception 'This stylist already has 4 consultations booked today';
    end if;
    -- 0092: only inside an appointment she already has, from half an hour in.
    if not p_allow_overlap and not exists (
      select 1 from bookings b join services sh on sh.id = b.service_id
      where b.staff_id = p_staff_id and b.date = p_date and b.status <> 'cancelled'
        and (b.status <> 'pending' or b.hold_expires_at is null or b.hold_expires_at > now())
        and sh.category <> 'Consultation'
        and b.start_time + interval '30 minutes' <= p_start_time
        and b.end_time >= v_end_time
    ) then
      raise exception 'A consultation is fitted in while the stylist is already with a client - please pick one of the times shown';$p$);

-- 2. The day rules for shorter work leave consultations alone...
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
$p$if v_has_pol and not p_allow_overlap then$p$,
$p$if v_has_pol and not p_allow_overlap and v_service_name <> 'Consultation' then$p$);

select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
$p$elsif not v_daily_limited and not v_is_bridal and not v_colour_hold_over then$p$,
$p$elsif not v_daily_limited and not v_is_bridal and not v_colour_hold_over and v_service_name <> 'Consultation' then$p$);

-- ...and a consultation is not one of her shorter appointments of the day.
select pg_temp.patch_fn('book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean)'::regprocedure,
$p$and b.status <> 'cancelled' and not sv4.daily_limited;$p$,
$p$and b.status <> 'cancelled' and not sv4.daily_limited and sv4.category <> 'Consultation';$p$);

-- 3. Cancellations in the next 7 days at once; later ones in the 20:00 report.
select pg_temp.patch_fn('hano_mail_due()'::regprocedure,
$p$where a.sent_at is null and a.kind in ('new', 'moved', 'edited') and a.created_at < v_to;$p$,
$p$where a.sent_at is null and a.created_at < v_to
         and (a.kind in ('new', 'moved', 'edited') or (a.kind = 'cancelled' and a.appointment_date > v_today + 7));$p$);

select pg_temp.patch_fn('hano_mail_due()'::regprocedure,
$p$where a.id = any(v_ids) and a.kind in ('moved', 'edited')$p$,
$p$where a.id = any(v_ids) and a.kind in ('moved', 'edited', 'cancelled')$p$);

select pg_temp.patch_fn('hano_mail_due()'::regprocedure,
$p$and coalesce(b.status::text, '') <> 'cancelled'$p$,
$p$and (a.kind = 'cancelled' or coalesce(b.status::text, '') <> 'cancelled')$p$);

select pg_temp.patch_fn('hano_mail_due()'::regprocedure,
$p$where a.sent_at is null and a.kind in ('cancelled', 'late_cancelled');$p$,
$p$where a.sent_at is null and a.kind in ('cancelled', 'late_cancelled')
     and (a.kind = 'late_cancelled' or a.appointment_date <= v_today + 7);$p$);

-- 4. Booked today, for the panel's "new today" button.
create or replace function staff_new_today(p_pin text)
returns table (
  id uuid, date date, start_time time, end_time time, status text, customer_name text,
  service_name text, staff_name text, booked_online boolean, booked_at timestamptz
) language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
    select b.id, b.date, b.start_time, b.end_time, b.status::text, b.customer_name,
           sv.name, st.name, b.terms_version is not null, b.created_at
      from bookings b
      join services sv on sv.id = b.service_id
      join staff st on st.id = b.staff_id
     where b.created_at >= ((now() at time zone 'Europe/Oslo')::date)::timestamp at time zone 'Europe/Oslo'
       and not b.is_test and b.status <> 'pending'
     order by b.created_at desc;
end $$;
revoke all on function staff_new_today(text) from public;
grant execute on function staff_new_today(text) to anon, authenticated;

-- ═══ THE RULES, TRIED ON MADE-UP BOOKINGS AND UNDONE AGAIN ═══
create or replace function pg_temp.check_0092() returns text language plpgsql as $$
declare
  v_kani uuid; v_bal uuid; v_cut uuid; v_con uuid; v_res text := ''; v_day date;
  v_wed date; v_tue date; v_due jsonb;
begin
  select id into v_kani from staff where name like 'Kani%' limit 1;
  select id into v_bal from services where name = 'Balayage / Highlights';
  select id into v_cut from services where name = 'Haircut + Wash + Blowdry';
  select id into v_con from services where category = 'Consultation' limit 1;

  -- A Wednesday and a Tuesday about seven weeks ahead with nothing for Kani.
  v_day := current_date + 45;
  while (v_wed is null or v_tue is null) and v_day < current_date + 85 loop
    if extract(isodow from v_day) in (2, 3)
       and not exists (select 1 from bookings b where b.staff_id = v_kani and b.date = v_day and b.status <> 'cancelled')
       and not exists (select 1 from blocked_slots s where s.date = v_day and (s.staff_id = v_kani or s.staff_id is null))
       and not exists (select 1 from colour_pattern_date c where c.staff_id = v_kani and c.date = v_day)
       and not (select closed from salon_day(v_day)) then
      if extract(isodow from v_day) = 3 and v_wed is null then v_wed := v_day; end if;
      if extract(isodow from v_day) = 2 and v_tue is null then v_tue := v_day; end if;
    end if;
    v_day := v_day + 1;
  end loop;

  begin
    perform set_config('app.booking_notify', 'false', true);
    insert into colour_pattern_date (staff_id, date, pattern) values (v_kani, v_wed, '11-15'), (v_kani, v_tue, '11-15');

    -- a: nothing booked that day - no consultation.
    begin perform book_appointment_core(v_con, v_kani, v_wed, '12:45', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0092', null, false, true, true); v_res := v_res || 'a:ok '; exception when others then v_res := v_res || 'a:no '; end;
    -- b: an 11:00 colour.
    begin perform book_appointment_core(v_bal, v_kani, v_wed, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0092', null, false, true, true); v_res := v_res || 'b:ok '; exception when others then v_res := v_res || 'b:no '; end;
    -- c: a consultation inside it.
    begin perform book_appointment_core(v_con, v_kani, v_wed, '12:45', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0092', null, false, true, true); v_res := v_res || 'c:ok '; exception when others then v_res := v_res || 'c:no '; end;
    -- d: after the colour, nothing else booked - no consultation.
    begin perform book_appointment_core(v_con, v_kani, v_wed, '15:45', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0092', null, false, true, true); v_res := v_res || 'd:ok '; exception when others then v_res := v_res || 'd:no '; end;
    -- g, h: two cuts still fit - the consultation is not one of her two.
    begin perform book_appointment_core(v_cut, v_kani, v_wed, '15:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0092', null, false, true, true); v_res := v_res || 'g:ok '; exception when others then v_res := v_res || 'g:no '; end;
    begin perform book_appointment_core(v_cut, v_kani, v_wed, '16:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0092', null, false, true, true); v_res := v_res || 'h:ok '; exception when others then v_res := v_res || 'h:no '; end;
    -- i: a consultation inside the 16:00 cut, half an hour in.
    begin perform book_appointment_core(v_con, v_kani, v_wed, '16:30', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0092', null, false, true, true); v_res := v_res || 'i:ok '; exception when others then v_res := v_res || 'i:no '; end;
    -- e, f: Tuesday (colours only) - a consultation inside the colour.
    begin perform book_appointment_core(v_bal, v_kani, v_tue, '11:00', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0092', null, false, true, true); v_res := v_res || 'e:ok '; exception when others then v_res := v_res || 'e:no '; end;
    begin perform book_appointment_core(v_con, v_kani, v_tue, '13:45', 'Check', 'kontroll@studioserena.no', '+4791234567', 'TEST BOOKING 0092', null, false, true, true); v_res := v_res || 'f:ok '; exception when others then v_res := v_res || 'f:no '; end;

    -- j, k: a cancellation 3 days ahead is due at once; one 20 days ahead waits.
    insert into hano_alerts (kind, appointment_date, detail) values
      ('cancelled', current_date + 3, 'TEST 0092 near'), ('cancelled', current_date + 20, 'TEST 0092 far');
    v_due := hano_mail_due();
    v_res := v_res || 'j:' || case when coalesce(v_due->>'alerts', '') like '%TEST 0092 near%' then 'ok' else 'no' end || ' ';
    v_res := v_res || 'k:' || case when coalesce(v_due->>'alerts', '') like '%TEST 0092 far%' then 'no' else 'ok' end || ' ';

    raise exception 'UNDO_0092_CHECK';
  exception when others then
    if sqlerrm <> 'UNDO_0092_CHECK' then v_res := v_res || ' error: ' || sqlerrm; end if;
  end;
  return trim(v_res);
end $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%0092: only inside an appointment%' from pg_proc where proname = 'book_appointment_core')    as consultations_inside_only,
  (select prosrc like '%sv4.category <> ''Consultation''%' from pg_proc where proname = 'book_appointment_core')   as not_counted_as_short_work,
  (select prosrc like '%a.appointment_date <= v_today + 7%' from pg_proc where proname = 'hano_mail_due')          as later_cancellations_in_report,
  has_function_privilege('anon', 'staff_new_today(text)', 'execute')                                             as new_today_button,
  r = 'a:no b:ok c:ok d:no g:ok h:ok i:ok e:ok f:ok j:ok k:ok'                                                    as rules_tried_and_undone,
  r                                                                                                               as details
from (select pg_temp.check_0092() as r) x;
