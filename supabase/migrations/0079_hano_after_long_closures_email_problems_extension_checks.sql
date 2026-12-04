-- 0079 - Three small things (4 December 2026).
--
--   1. THE 16:00 HANO EMAIL AFTER A LONG CLOSURE. The email for the next open
--      day looked only 14 days ahead. Closed for longer than that (a summer
--      holiday), and the day the salon opens again was never in any 16:00
--      email - nor were later bookings for it sent as "new". It now looks up
--      to 120 days ahead. On an ordinary day nothing changes: the next open
--      day is tomorrow, or Monday after a weekend.
--
--   2. EMAILS THAT COULD NOT BE SENT ARE SHOWN TO THE OWNER. An email that
--      still fails after five tries used to stop there with nobody told. The
--      panel now shows a red "!" on the Owner button, and Owner -> Settings
--      lists each one with "Try again" and "Hide".
--
--   3. A NEW EXTENSIONS ORDER NEEDS the client's name, phone and email, and
--      the colour, length and quantity; length is whole centimetres and
--      quantity whole grams. The panel checks this as it is typed; the
--      database now refuses an order without it too.
--
-- Paste the whole file into the Supabase SQL editor and run it once. Safe to
-- run again. The check at the bottom should show three "true".

-- ═══ 1. LOOK FURTHER AHEAD FOR THE NEXT OPEN DAY ═══

create or replace function hano_upcoming_dates(p_today date)
returns date[] language sql stable security definer set search_path = public as $$
  with d as (select (p_today + i)::date as day from generate_series(1, 120) as i),
       fo as (select min(d.day) as first_open
                from d cross join lateral salon_day(d.day) sd
               where not sd.closed)
  select array_agg(d.day order by d.day) from d, fo where d.day <= fo.first_open;
$$;

-- ═══ 2. EMAILS THAT COULD NOT BE SENT ═══

-- How many - for the red mark. The team PIN is enough: it says nothing about
-- whom they were to.
create or replace function staff_email_problem_count(p_pin text)
-- Not "stable": the PIN check inside it writes (the wrong-tries count), and
-- the API runs stable functions read-only.
returns integer language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return (select count(*)::int from message_outbox
           where status = 'failed' and created_at > now() - interval '30 days');
end; $$;

revoke all on function staff_email_problem_count(text) from public, authenticated;
grant execute on function staff_email_problem_count(text) to anon;

-- Which ones - for the owner.
create or replace function owner_email_problems(p_pin text)
returns table (id bigint, message_key text, email text, created_at timestamptz, attempts integer,
               last_error text, booking_date date, booking_time time, customer_name text)
language plpgsql security definer set search_path = public as $$
begin
  if not is_owner_pin(p_pin) then raise exception 'Invalid owner PIN'; end if;
  return query
    select m.id, m.message_key, m.email, m.created_at, m.attempts, m.last_error,
           b.date, b.start_time, b.customer_name
      from message_outbox m
      left join bookings b on b.id = m.booking_id
     where m.status = 'failed' and m.created_at > now() - interval '30 days'
     order by m.created_at desc
     limit 50;
end; $$;

revoke all on function owner_email_problems(text) from public, authenticated;
grant execute on function owner_email_problems(text) to anon;

-- "Try again" puts it back in the queue with a fresh five tries and sends at
-- once; "Hide" sets it aside (cancelled, with the reason kept).
create or replace function owner_resolve_email(p_pin text, p_id bigint, p_retry boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_owner_pin(p_pin) then raise exception 'Invalid owner PIN'; end if;
  if p_retry then
    update message_outbox
       set status = 'pending', attempts = 0, send_after = now(), last_error = null
     where message_outbox.id = p_id and status = 'failed';
    perform drain_message_outbox();
  else
    update message_outbox
       set status = 'cancelled',
           last_error = left('Hidden by the owner. ' || coalesce(last_error, ''), 500)
     where message_outbox.id = p_id and status = 'failed';
  end if;
end; $$;

revoke all on function owner_resolve_email(text, bigint, boolean) from public, authenticated;
grant execute on function owner_resolve_email(text, bigint, boolean) to anon;

-- ═══ 3. WHAT A NEW EXTENSIONS ORDER NEEDS ═══

create or replace function staff_add_extension_order(
  p_pin text, p_customer_name text, p_customer_phone text, p_customer_email text,
  p_customer_instagram text, p_staff_id uuid, p_colour text, p_length_cm text,
  p_quantity text, p_supplier text, p_total_agreed numeric, p_deposit_amount numeric,
  p_deposit_paid boolean, p_notes text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if coalesce(trim(p_customer_name), '') = '' then raise exception 'Add the client''s name'; end if;
  if coalesce(trim(p_customer_phone), '') = '' then raise exception 'Add a phone number'; end if;
  if coalesce(trim(p_customer_email), '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Add the client''s email address';
  end if;
  if coalesce(trim(p_colour), '') = '' then raise exception 'Add the colour'; end if;
  -- "50" (centimetres) and "100 g" (grams): digits, the unit optional.
  if coalesce(trim(p_length_cm), '') !~ '^\d{1,3}(\s*cm)?$' then
    raise exception 'The length is a number of centimetres, e.g. 50';
  end if;
  if coalesce(trim(p_quantity), '') !~* '^\d{1,4}(\s*g)?$' then
    raise exception 'The quantity is a number of grams, e.g. 100';
  end if;
  if coalesce(p_total_agreed, 0) < 0 or coalesce(p_deposit_amount, 0) < 0 then
    raise exception 'The total and the deposit cannot be below zero';
  end if;

  insert into extension_orders (
    customer_name, customer_phone, customer_email, customer_instagram, staff_id,
    colour, length_cm, quantity, supplier,
    total_agreed, deposit_amount, deposit_paid, notes
  ) values (
    trim(p_customer_name), trim(p_customer_phone),
    nullif(trim(coalesce(p_customer_email, '')), ''), instagram_handle(p_customer_instagram),
    p_staff_id,
    nullif(trim(coalesce(p_colour, '')), ''), nullif(trim(coalesce(p_length_cm, '')), ''),
    nullif(trim(coalesce(p_quantity, '')), ''), nullif(trim(coalesce(p_supplier, '')), ''),
    p_total_agreed, p_deposit_amount, coalesce(p_deposit_paid, false),
    nullif(trim(coalesce(p_notes, '')), '')
  ) returning id into v_id;
  return v_id;
end; $$;

-- ═══ CHECK ═══
-- Three "true" means everything above is in place.
select
  pg_get_functiondef('hano_upcoming_dates(date)'::regprocedure) like '%generate_series(1, 120)%' as hano_looks_further,
  exists (select 1 from pg_proc where proname = 'owner_email_problems')
    and exists (select 1 from pg_proc where proname = 'owner_resolve_email')
    and exists (select 1 from pg_proc where proname = 'staff_email_problem_count')        as email_problems_shown,
  pg_get_functiondef('staff_add_extension_order(text,text,text,text,text,uuid,text,text,text,text,numeric,numeric,boolean,text)'::regprocedure)
    like '%number of grams%'                                                               as extension_checks;
