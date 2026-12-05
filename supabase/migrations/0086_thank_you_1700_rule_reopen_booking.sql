-- 0086 - A thank-you email at the end of every visit, and no 17:00 second
-- client when a four-hour colour sits at 13:00 (5 December 2026).
--
-- 1. THANK-YOU. From 18:00 Oslo time (the salon closes 17:30), every client
--    whose appointment that day has finished gets one "Thank you for your
--    visit" email. Anyone still in the chair gets theirs 30 minutes after
--    they finish. Clients copied from Hano too - Hano sends no thank-yous.
--    Not to no-shows, cancellations, requests still waiting, test bookings,
--    or anyone without an email address. Once per appointment, ever.
--
-- 2. 17:00. Hassan takes a second client at 17:00 beside his 15:00 colour.
--    When the 13:00 appointment is itself a four-hour colour (any of them;
--    bridal is not a colour), it ends at 17:00 and he is finishing it then,
--    so online booking no longer offers that 17:00 client. Staff can still
--    add one by hand in the panel, which marks the slot.
--
--    Also: two messages a client can see while booking still said "ring" /
--    "call the salon". The salon is reached on WhatsApp.
--
-- 3. ONLINE BOOKING REOPENS, as real bookings. Online: never at weekends
--    (any stylist; the panel still can), and Hassan's four-hour colours never
--    at 13:00.
--
-- Safe to run again. The check at the bottom should show six "true".

-- ═══ 1. THANK-YOU ═══
create or replace function enqueue_visit_thank_yous()
returns int language plpgsql security definer set search_path = public as $$
declare
  v_now timestamp := now() at time zone 'Europe/Oslo';
  v_n int := 0;
  r record;
begin
  if v_now::time < time '18:00' then return 0; end if;
  for r in
    select b.id from bookings b
     where b.date = v_now::date
       and b.status in ('confirmed', 'arrived', 'completed')
       and not coalesce(b.is_test, false)
       and coalesce(trim(b.customer_email), '') <> ''
       and b.end_time <= (v_now - interval '30 minutes')::time
       and not exists (select 1 from message_outbox o
                        where o.booking_id = b.id and o.message_key = 'visit_thank_you')
  loop
    perform enqueue_message(r.id, 'visit_thank_you');
    v_n := v_n + 1;
  end loop;
  return v_n;
end; $$;

revoke all on function enqueue_visit_thank_yous() from public, anon, authenticated;

-- Every quarter of an hour; it does nothing before 18:00.
select cron.unschedule(jobid) from cron.job where jobname = 'visit-thank-you';
select cron.schedule('visit-thank-you', '*/15 * * * *', 'select enqueue_visit_thank_yous()');

-- ═══ 2. NO 17:00 SECOND CLIENT AFTER A 13:00 COLOUR ═══
create or replace function second_client_1700_closed(p_staff_id uuid, p_date date)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select allow_overlap_booking from staff where id = p_staff_id), false)
    -- a four-hour colour starting at 13:00
    and exists (
      select 1 from bookings b left join services sv on sv.id = b.service_id
       where b.staff_id = p_staff_id and b.date = p_date and b.status <> 'cancelled'
         and b.start_time = time '13:00'
         and b.end_time - b.start_time >= interval '240 minutes'
         and coalesce(sv.category, '') not in ('Bridal', 'Special Occasions'))
    -- and something running across 17:00, so a 17:00 client would be a second one
    and exists (
      select 1 from bookings b
       where b.staff_id = p_staff_id and b.date = p_date and b.status <> 'cancelled'
         and b.start_time < time '17:00' and b.end_time > time '17:00');
$$;

revoke all on function second_client_1700_closed(uuid, date) from public, anon, authenticated;

-- book_appointment as it stands, with the 17:00 check before the booking is
-- made and the two "ring the salon" messages reworded.
create or replace function public.book_appointment(p_service_id uuid, p_staff_id uuid, p_date date, p_start_time time without time zone, p_customer_name text, p_customer_email text, p_customer_phone text, p_notes text DEFAULT NULL::text, p_addon_ids uuid[] DEFAULT NULL::uuid[], p_terms_version integer DEFAULT NULL::integer, p_first_name text DEFAULT NULL::text, p_last_name text DEFAULT NULL::text, p_instagram text DEFAULT NULL::text, p_sms_consent boolean DEFAULT false)
 returns bookings
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v_current int; v_booking bookings; v_full text; v_skip_confirm boolean := false;
begin
  if not booking_rate_ok(p_customer_phone) then
    raise exception 'That is a lot of bookings in a short time. Please send the salon a WhatsApp message and we will help.';
  end if;
  insert into booking_attempts (phone_key) values (phone_key(p_customer_phone));

  declare v_ext_block text;
  begin
    v_ext_block := extensions_booking_block(p_customer_phone, p_service_id, p_addon_ids, p_date);
    if v_ext_block is not null then raise exception '%', v_ext_block; end if;
  end;

  if client_must_call(p_customer_phone, p_service_id) then
    raise exception 'Please send the salon a WhatsApp message to book this service';
  end if;

  select version into v_current from get_current_booking_terms();
  if p_terms_version is null then
    raise exception 'Please accept the cancellation policy before booking';
  end if;
  if v_current is not null and p_terms_version <> v_current then
    raise exception 'The cancellation policy has changed - please reload and read it again';
  end if;

  if coalesce(trim(p_first_name), '') <> '' or coalesce(trim(p_last_name), '') <> '' then
    if coalesce(trim(p_first_name), '') = '' then raise exception 'Please give your first name'; end if;
    if coalesce(trim(p_last_name), '') = '' then raise exception 'Please give your last name'; end if;
    v_full := trim(p_first_name) || ' ' || trim(p_last_name);
  else
    v_full := trim(coalesce(p_customer_name, ''));
    if v_full = '' then raise exception 'Please give your name'; end if;
  end if;

  -- Never online at weekends, whoever the stylist (staff book them in the panel).
  if extract(isodow from p_date) in (6, 7) then
    raise exception 'The salon is closed at weekends online - please pick a weekday';
  end if;

  if p_start_time = time '17:00' and second_client_1700_closed(p_staff_id, p_date) then
    raise exception 'Slot no longer available';
  end if;

  if is_extensions_booking(p_service_id, p_addon_ids) then
    select coalesce(o.deposit_paid, false) into v_skip_confirm
      from extension_orders o
     where phone_key(o.customer_phone) = phone_key(p_customer_phone)
       and coalesce(o.status, '') <> 'cancelled'
     order by o.ordered_at desc nulls last
     limit 1;
  end if;

  v_booking := book_appointment_core(
    p_service_id, p_staff_id, p_date, p_start_time,
    v_full, p_customer_email, p_customer_phone,
    p_notes, p_addon_ids, false, true, coalesce(v_skip_confirm, false));

  -- Hassan's four-hour colours start at 11:00 or 15:00 online, never 13:00.
  -- (His schedule already says so; this holds whatever the schedule becomes.
  -- Raising here undoes the booking just made.)
  if v_booking.start_time = time '13:00'
     and v_booking.end_time - v_booking.start_time >= interval '240 minutes'
     and coalesce((select allow_overlap_booking from staff where id = p_staff_id), false)
     and coalesce((select category from services where id = p_service_id), '')
         not in ('Bridal', 'Special Occasions') then
    raise exception 'Four-hour colours start at 11:00 or 15:00 - please pick one of those times';
  end if;

  update bookings set
    terms_version = p_terms_version,
    terms_accepted_at = now(),
    customer_first_name = nullif(trim(coalesce(p_first_name, '')), ''),
    customer_last_name  = nullif(trim(coalesce(p_last_name, '')), ''),
    customer_instagram  = instagram_handle(p_instagram),
    sms_consent         = coalesce(p_sms_consent, false)
  where id = v_booking.id
  returning * into v_booking;

  return v_booking;
end; $function$;

-- ═══ 3. ONLINE BOOKING OPEN AGAIN (paused since 1 October by 0058) ═══
-- Real bookings: book_appointment never marks a booking as a test. Only the
-- private test link (book_appointment_test) does.
grant execute on function book_appointment(uuid, uuid, date, time, text, text, text, text, uuid[], integer, text, text, text, boolean) to anon;
grant execute on function join_waitlist(text, text, text, uuid, uuid, date, date, text, boolean, text, text) to anon;

-- ═══ CHECK ═══
select
  has_function_privilege('anon', 'book_appointment(uuid, uuid, date, time, text, text, text, text, uuid[], integer, text, text, text, boolean)', 'execute') as booking_open,
  (select prosrc like '%isodow%' and prosrc like '%11:00 or 15:00%'
     from pg_proc where proname = 'book_appointment')                                as weekend_and_1300_rules_on,
  exists (select 1 from cron.job where jobname = 'visit-thank-you')                   as thank_you_job_on,
  (select prosrc like '%second_client_1700_closed%'
     from pg_proc where proname = 'book_appointment')                                as online_1700_rule_on,
  (select prosrc not like '%ring the salon%' and prosrc not like '%call the salon%'
     from pg_proc where proname = 'book_appointment')                                as no_call_wording,
  enqueue_visit_thank_yous() >= 0                                                     as thank_you_runs;
