-- 0071 - Email only: offers by email, never by text.
--
-- Asked for on 3 December 2026: the system sends emails and nothing else.
-- 1. The booking form's optional box was "Text me about offers and openings".
--    It is now "Email me about offers and upcoming events", and ticking it is
--    kept on the booking as its own consent (email_offers_consent, with the
--    time it was given) - never as SMS consent. The booking page records it
--    straight after the booking is made, with the booking's id and reference,
--    which only the person who has just booked has, and only within the hour.
-- 2. The owner panel's client export gets a column for it, so the salon can
--    see who said yes before sending an offer.
-- The sender (send-message) no longer sends texts at all, and the waiting
-- list and booking form no longer ask about them; that is in the code.
--
-- Run it whole in the Supabase SQL editor. Safe to run twice.

begin;

-- 1. The consent, on the booking
alter table bookings
  add column if not exists email_offers_consent boolean not null default false,
  add column if not exists email_offers_consent_at timestamptz;

create or replace function record_email_offers_consent(p_booking_id uuid, p_booking_ref text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update bookings
     set email_offers_consent = true,
         email_offers_consent_at = now()
   where id = p_booking_id
     and lower(booking_ref) = lower(trim(coalesce(p_booking_ref, '')))
     and created_at > now() - interval '1 hour'
     and coalesce(customer_email, '') <> '';
  return found;
end; $$;
revoke all on function record_email_offers_consent(uuid, text) from public, authenticated;
grant execute on function record_email_offers_consent(uuid, text) to anon;

-- 2. The client export, with the answer
drop function if exists admin_export_clients(text, date, date);
create function admin_export_clients(p_pin text, p_from date, p_to date)
returns table(booking_ref text, date date, start_time time, staff_name text, service_name text,
              customer_name text, customer_phone text, customer_email text, notes text,
              status booking_status, amount_charged numeric, booked_at timestamptz,
              email_offers boolean)
language plpgsql security definer set search_path = public as $$
declare v_count int;
begin
  if not is_owner_pin(p_pin) then raise exception 'Invalid owner PIN'; end if;
  if p_from is null or p_to is null then raise exception 'A date range is required'; end if;
  if p_to < p_from then raise exception 'The end date is before the start date'; end if;

  select count(*) into v_count from bookings b where b.date between p_from and p_to;

  insert into activity_log (action, detail)
  values ('data_export',
          format('Client export: %s bookings, %s to %s', v_count, p_from, p_to));

  return query
  select b.booking_ref, b.date, b.start_time, st.name, sv.name,
         b.customer_name, b.customer_phone, b.customer_email, b.notes,
         b.status, b.amount_charged, b.created_at,
         coalesce(b.email_offers_consent, false)
  from bookings b
  join staff st on st.id = b.staff_id
  join services sv on sv.id = b.service_id
  where b.date between p_from and p_to
  order by b.date, b.start_time;
end; $$;
revoke all on function admin_export_clients(text, date, date) from public, authenticated;
grant execute on function admin_export_clients(text, date, date) to anon;

commit;

-- Should print: true, true, true
select
  exists (select 1 from information_schema.columns
           where table_name = 'bookings' and column_name = 'email_offers_consent') as consent_column_ready,
  has_function_privilege('anon', 'public.record_email_offers_consent(uuid, text)', 'execute') as page_can_record_it,
  exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = 'admin_export_clients'
             and pg_get_function_result(p.oid) like '%email_offers%') as export_shows_it;
