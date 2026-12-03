-- 0069 - Private links: only the client can see or cancel her appointment.
--
-- Asked for on 3 December 2026. Until now My Appointments showed every booking
-- for an email address and phone number, and let whoever typed them in cancel.
-- Anyone who knew both - a friend, an ex, a colleague - could read a client's
-- appointments and cancel them, even leaving her with a late-cancellation fee.
--
-- Now:
-- 1. Each email with a "View or cancel" button (booked, approved, moved)
--    carries the client's own private link. Opening it shows that one
--    appointment, with Cancel. The link holds a long random code; only a
--    scrambled copy (sha256) is kept here, so the codes cannot be read back
--    out of the database.
-- 2. My Appointments no longer shows anything for an email and a phone
--    number. A client who has lost her email types her address and is sent
--    fresh links, to that address only. The page answers the same whether or
--    not there is a booking, so it cannot be used to find out who is a
--    client. Three requests an hour per address. Email only - the salon has
--    no SMS - and anyone without access to her email messages on Instagram.
-- 3. The three functions that took email + phone as proof are dropped:
--    get_my_bookings, cancel_my_booking, cancellation_quote.
-- 4. drain_message_outbox (sends whatever is queued) could be run by anyone
--    on the internet. Only the 5-minute job and the link request use it.
-- 5. Booking a second appointment online: the page asks whether she is sure
--    and whether to cancel the other one (see has_upcoming_booking below).
-- 6. Every address the emails send people to is a clean one, the same as on
--    the site (vercel.json): /book, /appointments/<code>,
--    /waitlist-leave/<code>. The old .html addresses still forward, so
--    emails already sent keep working.
--
-- The email sender (send-message) must already know the new "booking_links"
-- email when this runs.
--
-- Run it whole in the Supabase SQL editor.

begin;

-- 1. The links
create table if not exists booking_links (
  token_hash text primary key,
  booking_id uuid not null references bookings(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists booking_links_booking_idx on booking_links (booking_id);
alter table booking_links enable row level security;
revoke all on booking_links from anon, authenticated;

-- The stored, scrambled form of a link code.
create or replace function booking_link_hash(p_token text)
returns text language sql immutable set search_path = public as $$
  select encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
$$;
revoke all on function booking_link_hash(text) from public, anon, authenticated;

-- A new private link for one booking. Only the email queue and the link
-- request call it, so nobody else is allowed to. Links for appointments long
-- past are cleared out on the way.
create or replace function issue_booking_link(p_booking_id uuid)
returns text language plpgsql volatile security definer set search_path = public as $$
declare v_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  delete from booking_links l using bookings b
   where b.id = l.booking_id and b.date < (now() at time zone 'Europe/Oslo')::date - 60;
  insert into booking_links (token_hash, booking_id) values (booking_link_hash(v_token), p_booking_id);
  return get_site_url() || '/appointments/' || v_token;
end; $$;
revoke all on function issue_booking_link(uuid) from public, anon, authenticated;

-- The emails with a "View or cancel" button get her own link: a new one each
-- time, and only when there is an address to send it to. Otherwise as before.
create or replace function enqueue_message(p_booking_id uuid, p_key text,
  p_send_after timestamptz default now(), p_extra jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_b bookings; v_link jsonb := '{}'::jsonb;
begin
  select * into v_b from bookings where id = p_booking_id;
  if v_b.id is null then return; end if;

  if p_key in ('booking_confirmed', 'request_approved', 'rescheduled')
     and coalesce(trim(v_b.customer_email), '') <> '' then
    v_link := jsonb_build_object('manageUrl', issue_booking_link(p_booking_id));
  end if;

  -- No address, nothing to send to. Recorded as cancelled rather than left
  -- pending forever, so the queue does not silently fill with the unsendable.
  insert into message_outbox (booking_id, message_key, lang, email, phone, sms_consent,
                              context, send_after, status)
  values (
    p_booking_id, p_key, 'no',
    nullif(trim(coalesce(v_b.customer_email, '')), ''),
    nullif(trim(coalesce(v_b.customer_phone, '')), ''),
    coalesce(v_b.sms_consent, false),
    booking_message_context(p_booking_id) || v_link || coalesce(p_extra, '{}'::jsonb),
    p_send_after,
    case when coalesce(v_b.customer_email, '') = '' and coalesce(v_b.customer_phone, '') = ''
         then 'cancelled' else 'pending' end
  )
  on conflict do nothing;
end; $$;

-- The appointment behind a link. Nothing for a wrong code, for a client whose
-- details were erased, or for an appointment more than 30 days past.
create or replace function get_booking_by_link(p_token text)
returns table(
  first_name text, booking_ref text, date date, start_time time, end_time time, status text,
  service_name text, staff_name text, addons text,
  expected_total numeric, expected_total_is_estimate boolean, amount_charged numeric,
  is_past boolean, can_cancel boolean, is_late boolean, fee numeric, fee_is_estimate boolean,
  notice_hours integer, cancellation_fee numeric, late_cancellation boolean)
language plpgsql security definer set search_path = public as $$
declare v_notice int; v_pct int;
begin
  if length(coalesce(p_token, '')) < 32 then return; end if;
  select p.notice_hours, p.fee_percent into v_notice, v_pct from get_cancellation_policy() p;

  return query
  with b as (
    select bk.*, ((bk.date + bk.start_time) at time zone 'Europe/Oslo') as starts_at
      from booking_links l
      join bookings bk on bk.id = l.booking_id
     where l.token_hash = booking_link_hash(p_token)
       and coalesce(bk.customer_email, '') <> ''
       and bk.date >= (now() at time zone 'Europe/Oslo')::date - 30
  )
  select coalesce(b.customer_first_name, split_part(b.customer_name, ' ', 1)),
         b.booking_ref, b.date, b.start_time, b.end_time, b.status::text,
         sv.name, st.name, booking_addons_label(b.id),
         b.expected_total, coalesce(b.expected_total_is_estimate, false), b.amount_charged,
         b.starts_at < now(),
         b.status in ('pending', 'confirmed') and b.starts_at > now(),
         extract(epoch from (b.starts_at - now())) / 3600.0 < v_notice,
         case when extract(epoch from (b.starts_at - now())) / 3600.0 >= v_notice then 0::numeric
              when b.expected_total is null then null
              else round(b.expected_total * v_pct / 100.0, 0) end,
         coalesce(b.expected_total_is_estimate, false),
         v_notice, b.cancellation_fee, coalesce(b.late_cancellation, false)
    from b
    join services sv on sv.id = b.service_id
    join staff st on st.id = b.staff_id;
end; $$;
grant execute on function get_booking_by_link(text) to anon;

-- Cancel through the link. The same rules as before: free with enough
-- notice, half price inside it - which the page showed her before she pressed.
create or replace function cancel_booking_by_link(p_token text)
returns table(status text, late_cancellation boolean, cancellation_fee numeric)
language plpgsql security definer set search_path = public as $$
declare v_b bookings; v_notice int; v_pct int; v_hours numeric; v_late boolean; v_fee numeric;
begin
  select bk.* into v_b
    from booking_links l join bookings bk on bk.id = l.booking_id
   where l.token_hash = booking_link_hash(p_token)
     and coalesce(bk.customer_email, '') <> '';
  if v_b.id is null then raise exception 'This link does not work any more'; end if;
  if v_b.status not in ('pending', 'confirmed') then
    raise exception 'This appointment is already cancelled or finished';
  end if;

  v_hours := extract(epoch from (((v_b.date + v_b.start_time) at time zone 'Europe/Oslo') - now())) / 3600.0;
  if v_hours <= 0 then raise exception 'This appointment has already started'; end if;

  select p.notice_hours, p.fee_percent into v_notice, v_pct from get_cancellation_policy() p;
  v_late := v_hours < v_notice;
  v_fee := case when not v_late then null
                when v_b.expected_total is null then null
                else round(v_b.expected_total * v_pct / 100.0, 0) end;

  update bookings set status = 'cancelled', cancelled_at = now(),
         late_cancellation = v_late, cancellation_fee = v_fee
   where bookings.id = v_b.id;

  return query select 'cancelled'::text, v_late, v_fee;
end; $$;
grant execute on function cancel_booking_by_link(text) to anon;

-- 2. "Email me my link". Always the same answer; the email goes only to the
-- address on the booking, with a link for each upcoming appointment.
create or replace function request_booking_links(p_email text, p_lang text default 'no')
returns void language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_id text;
  v_first record;
  v_links jsonb;
begin
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Enter the email address you booked with';
  end if;

  v_id := md5(v_email);
  delete from auth_failures where kind = 'link_request' and at < now() - interval '1 day';
  if (select count(*) from auth_failures
       where kind = 'link_request' and identity = v_id and at > now() - interval '1 hour') >= 3 then
    raise exception 'We have already sent links to this address. Check your inbox and spam folder, or try again in an hour.';
  end if;
  if (select count(*) from auth_failures
       where kind = 'link_request' and at > now() - interval '1 hour') >= 60 then
    raise exception 'We cannot send links just now. Message us on Instagram @studioserena.hair and we will help.';
  end if;
  insert into auth_failures (kind, identity) values ('link_request', v_id);

  select b.customer_email,
         coalesce(b.customer_first_name, split_part(b.customer_name, ' ', 1)) as first_name,
         b.date, b.start_time
    into v_first
    from bookings b
   where lower(b.customer_email) = v_email
     and b.status in ('pending', 'confirmed')
     and (b.date + b.start_time) at time zone 'Europe/Oslo' > now()
   order by b.date, b.start_time
   limit 1;
  if not found then return; end if;

  select jsonb_agg(jsonb_build_object(
           'date', to_char(x.date, 'YYYY-MM-DD'), 'startTime', to_char(x.start_time, 'HH24:MI'),
           'serviceName', x.service_name, 'staffName', x.staff_name,
           'url', issue_booking_link(x.id))
         order by x.date, x.start_time)
    into v_links
    from (select b.id, b.date, b.start_time, sv.name as service_name, st.name as staff_name
            from bookings b
            join services sv on sv.id = b.service_id
            join staff st on st.id = b.staff_id
           where lower(b.customer_email) = v_email
             and b.status in ('pending', 'confirmed')
             and (b.date + b.start_time) at time zone 'Europe/Oslo' > now()
           order by b.date, b.start_time
           limit 10) x;

  insert into message_outbox (booking_id, message_key, lang, email, phone, sms_consent,
                              context, send_after, status)
  values (null, 'booking_links', case when p_lang = 'en' then 'en' else 'no' end,
          v_first.customer_email, null, false,
          jsonb_build_object(
            'customerName', v_first.first_name, 'serviceName', '', 'staffName', '',
            'date', to_char(v_first.date, 'YYYY-MM-DD'),
            'startTime', to_char(v_first.start_time, 'HH24:MI'),
            'links', v_links),
          now(), 'pending');

  -- Straight away rather than at the next 5-minute run: she is waiting for it.
  perform drain_message_outbox();
end; $$;
grant execute on function request_booking_links(text, text) to anon;

-- 5. Booking a second appointment. Before confirming, the booking page asks
-- whether she already has one coming up with this email AND phone number,
-- so it can ask if she is sure. It only ever learns yes or no - never when,
-- or for what - and it cannot cancel anything: "cancel the other one" sends
-- her the links email instead. Ten checks an hour per phone number.
create or replace function has_upcoming_booking(p_email text, p_phone text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_phone text := phone_key(p_phone);
  v_id text;
begin
  if v_email = '' or length(v_phone) < 8 then return false; end if;
  v_id := md5('booking_check:' || v_phone);
  delete from auth_failures where kind = 'booking_check' and at < now() - interval '1 day';
  if (select count(*) from auth_failures
       where kind = 'booking_check' and identity = v_id and at > now() - interval '1 hour') >= 10 then
    return false;
  end if;
  insert into auth_failures (kind, identity) values ('booking_check', v_id);

  return exists (
    select 1 from bookings b
     where lower(b.customer_email) = v_email
       and phone_key(b.customer_phone) = v_phone
       and b.status in ('pending', 'confirmed')
       and (b.date + b.start_time) at time zone 'Europe/Oslo' > now());
end; $$;
grant execute on function has_upcoming_booking(text, text) to anon;

-- 3. The email + phone lookup goes
drop function if exists get_my_bookings(text, text);
drop function if exists cancel_my_booking(uuid, text, text);
drop function if exists cancellation_quote(uuid, text, text);

-- 4. Only the database runs the sender
revoke execute on function drain_message_outbox() from public, anon, authenticated;

-- 6. Clean addresses in the emails. As they were, apart from the addresses.
create or replace function booking_message_context(p_booking_id uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'customerName', coalesce(b.customer_first_name, split_part(b.customer_name, ' ', 1), b.customer_name),
    'serviceName',  sv.name,
    'staffName',    st.name,
    'date',         to_char(b.date, 'YYYY-MM-DD'),
    'startTime',    to_char(b.start_time, 'HH24:MI'),
    'endTime',      to_char(b.end_time, 'HH24:MI'),
    'bookingRef',   b.booking_ref,
    -- My Appointments. The emails with a "View or cancel" button replace this
    -- with her own private link (enqueue_message above).
    'manageUrl',    get_site_url() || '/appointments',
    -- Where she makes a new one.
    'bookUrl',      get_site_url() || '/book',
    'addons', coalesce((
      select jsonb_agg(jsonb_build_object('name', ba.name_at_booking, 'price', ba.price_at_booking)
                       order by ba.created_at)
      from booking_addons ba where ba.booking_id = b.id
    ), '[]'::jsonb),
    'lateCancellation', b.late_cancellation,
    'cancellationFee',  b.cancellation_fee,
    'noticeHours',      (select notice_hours from get_cancellation_policy())
  )
  from bookings b
  join services sv on sv.id = b.service_id
  join staff st on st.id = b.staff_id
  where b.id = p_booking_id;
$$;

create or replace function enqueue_waitlist_message(p_entry_id uuid, p_key text)
returns void language plpgsql security definer set search_path = public as $$
declare v_e waitlist_entries; v_service text; v_staff text; v_window text;
begin
  select * into v_e from waitlist_entries where id = p_entry_id;
  if v_e.id is null then return; end if;

  select name into v_service from services where id = v_e.service_id;
  select name into v_staff   from staff    where id = v_e.staff_id;

  -- "from 8 September", or "8-19 September" when she named a end date. Plain
  -- language, because it is read in a sentence rather than in a form.
  v_window := case
    when v_e.latest_date is null
      then to_char(v_e.earliest_date, 'DD.MM.YYYY')
    else to_char(v_e.earliest_date, 'DD.MM') || ' - ' || to_char(v_e.latest_date, 'DD.MM.YYYY')
  end;

  insert into message_outbox (booking_id, message_key, lang, email, phone, sms_consent,
                              context, send_after, status)
  values (
    null, p_key, v_e.lang,
    nullif(trim(coalesce(v_e.customer_email, '')), ''),
    nullif(trim(coalesce(v_e.customer_phone, '')), ''),
    coalesce(v_e.consent_sms, false),
    jsonb_build_object(
      'customerName',    coalesce(split_part(v_e.customer_name, ' ', 1), v_e.customer_name),
      'serviceName',     coalesce(v_service, ''),
      'staffName',       coalesce(v_staff, ''),
      -- The templates read date and startTime even where they do not show
      -- them; giving them the window start keeps every helper safe rather
      -- than having them guard against a missing date.
      'date',            to_char(v_e.earliest_date, 'YYYY-MM-DD'),
      'startTime',       '12:00',
      'waitlistWindow',  v_window,
      'bookUrl',         get_site_url() || '/book',
      -- One click off the list, rather than "reply to this email" and
      -- somebody doing it by hand.
      'leaveUrl',        get_site_url() || '/waitlist-leave/' || v_e.unsubscribe_token
    ),
    now(),
    case when coalesce(v_e.customer_email, '') = '' and coalesce(v_e.customer_phone, '') = ''
         then 'cancelled' else 'pending' end
  )
  on conflict do nothing;
end; $$;

commit;

-- Should print: true, true, true, true, true, 0, true
select
  to_regprocedure('public.get_booking_by_link(text)') is not null as open_by_link_ready,
  to_regprocedure('public.request_booking_links(text, text)') is not null as email_me_a_link_ready,
  to_regprocedure('public.has_upcoming_booking(text, text)') is not null as second_booking_check_ready,
  not has_function_privilege('anon', 'public.issue_booking_link(uuid)', 'execute') as links_made_only_inside,
  not has_function_privilege('anon', 'public.drain_message_outbox()', 'execute') as sender_locked,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('get_my_bookings', 'cancel_my_booking', 'cancellation_quote')) as old_lookup_left,
  not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
               where n.nspname = 'public'
                 and p.proname in ('booking_message_context', 'enqueue_waitlist_message', 'issue_booking_link')
                 and p.prosrc like '%.html%') as emails_use_clean_addresses;
