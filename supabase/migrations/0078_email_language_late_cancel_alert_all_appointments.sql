-- 0078 - Three things about the emails (4 December 2026).
--
--   1. ONE LANGUAGE PER EMAIL. Every booking email went out in Norwegian
--      (enqueue_message wrote 'no' on every one), and the service and add-on
--      names inside it were the English ones - so a Norwegian email said
--      "Women's haircut", and someone who booked on the English site got
--      Norwegian. The booking now remembers the language the site was in
--      (bookings.lang, set by the booking page straight after booking), every
--      email for it goes in that language, and the Norwegian names travel with
--      the English ones so the email can use the right one.
--
--   2. LATE CANCELLATIONS ARE EMAILED TO THE SALON. When a client cancels
--      herself less than the notice time before (24 hours), the salon gets an
--      email at once with her name, phone and email and the appointment, so it
--      can come out of Hano if it was put in. It goes to the same address as
--      the Hano emails (app_settings 'hano_email').
--
--   3. ONE LINK FOR ALL HER APPOINTMENTS. Any of her appointment links
--      (including the ones already sitting in emails) now opens a page with
--      every appointment she has coming up - each one can be cancelled there -
--      and the ones she has already had. "Email me my link" sends one link
--      instead of one per appointment.
--
-- Paste the whole file into the Supabase SQL editor and run it once. Safe to
-- run again. The check at the bottom should show four "true".

-- ═══ 1. THE LANGUAGE SHE BOOKED IN ═══

alter table bookings add column if not exists lang text not null default 'no';
alter table bookings drop constraint if exists bookings_lang_check;
alter table bookings add constraint bookings_lang_check check (lang in ('no', 'en'));

-- The Norwegian names next to the English ones. The email picks one by its
-- own language (supabase/functions/_shared/messages.ts), so a message that was
-- queued before she switched language still comes out whole in one language.
create or replace function booking_message_context(p_booking_id uuid)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select jsonb_build_object(
    'customerName', coalesce(b.customer_first_name, split_part(b.customer_name, ' ', 1), b.customer_name),
    'serviceName',   sv.name,
    'serviceNameNo', coalesce(nullif(sv.name_no, ''), sv.name),
    'staffName',     st.name,
    'date',          to_char(b.date, 'YYYY-MM-DD'),
    'startTime',     to_char(b.start_time, 'HH24:MI'),
    'endTime',       to_char(b.end_time, 'HH24:MI'),
    'bookingRef',    b.booking_ref,
    -- My Appointments. The emails with a "View or cancel" button replace this
    -- with her own private link (enqueue_message).
    'manageUrl',     get_site_url() || '/appointments',
    -- Where she makes a new one.
    'bookUrl',       get_site_url() || '/book',
    'addons', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name',   ba.name_at_booking,
               'nameNo', coalesce(nullif(a.name_no, ''), ba.name_at_booking),
               'price',  ba.price_at_booking)
             order by ba.created_at)
        from booking_addons ba
        left join addons a on a.id = ba.addon_id
       where ba.booking_id = b.id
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

-- Every email in the booking's own language. The first one (the confirmation,
-- or "request received") waits 30 seconds when the booking is brand new: the
-- booking page tells the database the language a moment after booking, and
-- sends it straight away then (set_booking_language). If the page never says,
-- it goes at the next five-minute run in Norwegian, as before.
create or replace function enqueue_message(
  p_booking_id uuid, p_key text,
  p_send_after timestamptz default now(), p_extra jsonb default '{}'::jsonb)
returns void
language plpgsql security definer
set search_path = public
as $$
declare v_b bookings; v_link jsonb := '{}'::jsonb; v_after timestamptz := p_send_after;
begin
  select * into v_b from bookings where id = p_booking_id;
  if v_b.id is null then return; end if;

  if p_key in ('booking_confirmed', 'request_approved', 'rescheduled', 'reminder')
     and coalesce(trim(v_b.customer_email), '') <> '' then
    v_link := jsonb_build_object('manageUrl', issue_booking_link(p_booking_id));
  end if;

  if p_key in ('booking_confirmed', 'request_received')
     and v_b.created_at > now() - interval '1 minute' then
    v_after := greatest(coalesce(p_send_after, now()), now() + interval '30 seconds');
  end if;

  -- No address, nothing to send to. Recorded as cancelled rather than left
  -- pending forever, so the queue does not silently fill with the unsendable.
  insert into message_outbox (booking_id, message_key, lang, email, phone, sms_consent,
                              context, send_after, status)
  values (
    p_booking_id, p_key, coalesce(v_b.lang, 'no'),
    nullif(trim(coalesce(v_b.customer_email, '')), ''),
    nullif(trim(coalesce(v_b.customer_phone, '')), ''),
    coalesce(v_b.sms_consent, false),
    booking_message_context(p_booking_id) || v_link || coalesce(p_extra, '{}'::jsonb),
    v_after,
    case when coalesce(v_b.customer_email, '') = '' and coalesce(v_b.customer_phone, '') = ''
         then 'cancelled' else 'pending' end
  )
  on conflict do nothing;
end; $$;

-- Called by the booking page right after a booking, with the language the
-- site is in. Only the booking's id and reference (which only she has)
-- unlock it, and only in the first hour - like record_email_offers_consent.
-- The emails already queued for the booking switch language with it, and the
-- held-back first email goes now.
create or replace function set_booking_language(p_booking_id uuid, p_booking_ref text, p_lang text)
returns boolean
language plpgsql security definer
set search_path = public
as $$
declare v_lang text := case when p_lang = 'en' then 'en' else 'no' end;
begin
  update bookings set lang = v_lang
   where id = p_booking_id
     and lower(booking_ref) = lower(trim(coalesce(p_booking_ref, '')))
     and created_at > now() - interval '1 hour';
  if not found then return false; end if;

  update message_outbox
     set lang = v_lang,
         send_after = case when message_key in ('booking_confirmed', 'request_received')
                           then least(send_after, now()) else send_after end
   where booking_id = p_booking_id and status = 'pending';

  if exists (select 1 from message_outbox
              where booking_id = p_booking_id and status = 'pending' and send_after <= now()) then
    perform drain_message_outbox();
  end if;
  return true;
end; $$;

revoke all on function set_booking_language(uuid, text, text) from public, authenticated;
grant execute on function set_booking_language(uuid, text, text) to anon;

-- The waiting-list emails carry the Norwegian service name too.
create or replace function enqueue_waitlist_message(p_entry_id uuid, p_key text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare v_e waitlist_entries; v_service text; v_service_no text; v_staff text; v_window text;
begin
  select * into v_e from waitlist_entries where id = p_entry_id;
  if v_e.id is null then return; end if;

  select name, coalesce(nullif(name_no, ''), name) into v_service, v_service_no
    from services where id = v_e.service_id;
  select name into v_staff from staff where id = v_e.staff_id;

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
      'serviceNameNo',   coalesce(v_service_no, v_service, ''),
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

-- ═══ 2. A LATE CANCELLATION IS EMAILED TO THE SALON ═══

alter table hano_alerts drop constraint if exists hano_alerts_kind_check;
alter table hano_alerts add constraint hano_alerts_kind_check
  check (kind in ('new', 'moved', 'cancelled', 'edited', 'late_cancelled'));

-- A client cancelling her own appointment, from her private link. One place
-- for the rules, used by the old single-appointment page and the new list:
-- the fee if it is late, and, if it is late, the email to the salon - sent at
-- once (hano_mail_tick), not at the next ten-minute run.
create or replace function client_cancel_booking(p_booking_id uuid)
returns table(status text, late_cancellation boolean, cancellation_fee numeric)
language plpgsql security definer
set search_path = public
as $$
declare
  v_b bookings; v_notice int; v_pct int; v_hours numeric; v_late boolean; v_fee numeric;
  v_left text;
begin
  select * into v_b from bookings where id = p_booking_id for update;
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

  -- A request the salon had not accepted yet was never in Hano: nothing to tell.
  if v_late and v_b.status = 'confirmed' then
    -- The ordinary "cancelled - remove it from Hano" alert, if the change just
    -- made one, is replaced by this fuller one rather than sent as well.
    delete from hano_alerts a
     where a.booking_id = v_b.id and a.sent_at is null and a.kind = 'cancelled';

    v_left := case when v_hours >= 1
                   then floor(v_hours)::int || ' h ' || floor((v_hours - floor(v_hours)) * 60)::int || ' min'
                   else greatest(1, floor(v_hours * 60))::int || ' min' end;

    insert into hano_alerts (booking_id, kind, appointment_date, detail)
    values (v_b.id, 'late_cancelled', v_b.date,
      case when coalesce(v_b.is_test, false) then 'TEST BOOKING - ' else '' end
      || coalesce(hano_line(v_b), v_b.customer_name)
      || E'\n' || 'Phone: ' || coalesce(nullif(trim(v_b.customer_phone), ''), '-')
      || '  ·  Email: ' || coalesce(nullif(trim(v_b.customer_email), ''), '-')
      || E'\n' || 'Cancelled ' || v_left || ' before the appointment'
      || case when v_fee is not null then ' · late cancellation fee ' || v_fee::bigint || ' kr' else '' end
      || coalesce(' · #' || upper(v_b.booking_ref), ''));

    perform hano_mail_tick();
  end if;

  return query select 'cancelled'::text, v_late, v_fee;
end; $$;

revoke all on function client_cancel_booking(uuid) from public, anon, authenticated;

-- The old single-appointment page's cancel, now through the same rules.
create or replace function cancel_booking_by_link(p_token text)
returns table(status text, late_cancellation boolean, cancellation_fee numeric)
language plpgsql security definer
set search_path = public
as $$
declare v_id uuid;
begin
  select bk.id into v_id
    from booking_links l join bookings bk on bk.id = l.booking_id
   where l.token_hash = booking_link_hash(p_token)
     and coalesce(bk.customer_email, '') <> '';
  if v_id is null then raise exception 'This link does not work any more'; end if;
  return query select * from client_cancel_booking(v_id);
end; $$;

revoke all on function cancel_booking_by_link(text) from public, authenticated;
grant execute on function cancel_booking_by_link(text) to anon;

-- ═══ 3. ONE LINK FOR ALL HER APPOINTMENTS ═══

-- Old links were cleared once their appointment was two months gone. A link
-- sent in the last two weeks is kept even so: "Email me my link" for someone
-- whose only appointments are in the past is tied to her latest one.
create or replace function issue_booking_link(p_booking_id uuid)
returns text
language plpgsql security definer
set search_path = public
as $$
declare v_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  delete from booking_links l using bookings b
   where b.id = l.booking_id
     and b.date < (now() at time zone 'Europe/Oslo')::date - 60
     and l.created_at < now() - interval '14 days';
  insert into booking_links (token_hash, booking_id) values (booking_link_hash(v_token), p_booking_id);
  return get_site_url() || '/appointments/' || v_token;
end; $$;

revoke all on function issue_booking_link(uuid) from public, anon, authenticated;

-- Whose link is this? The email address on the appointment it was made for.
-- A link works while its appointment is less than 30 days gone, or for two
-- weeks after it was sent.
create or replace function booking_link_owner(p_token text)
returns table(booking_id uuid, email text)
language sql stable security definer
set search_path = public
as $$
  select bk.id, lower(bk.customer_email)
    from booking_links l
    join bookings bk on bk.id = l.booking_id
   where length(coalesce(p_token, '')) >= 32
     and l.token_hash = booking_link_hash(p_token)
     and coalesce(trim(bk.customer_email), '') <> ''
     and (bk.date >= (now() at time zone 'Europe/Oslo')::date - 30
          or l.created_at > now() - interval '14 days')
   limit 1;
$$;

revoke all on function booking_link_owner(text) from public, anon, authenticated;

-- Every appointment booked with her email address in the last two years:
-- the ones coming up (with what cancelling now would cost) and the ones she
-- has had. The page sorts them into the two lists.
create or replace function get_my_appointments(p_token text)
returns table(
  first_name text, booking_ref text, date date, start_time time, end_time time,
  status text, was_declined boolean,
  service_name text, service_name_no text, staff_name text, addons text, addons_no text,
  expected_total numeric, expected_total_is_estimate boolean, amount_charged numeric,
  is_past boolean, can_cancel boolean, is_late boolean, fee numeric, fee_is_estimate boolean,
  notice_hours integer, cancellation_fee numeric, late_cancellation boolean, from_link boolean)
language sql stable security definer
set search_path = public
as $$
  with o as (select * from booking_link_owner(p_token)),
  pol as (select p.notice_hours, p.fee_percent from get_cancellation_policy() p),
  b as (
    select bk.*, ((bk.date + bk.start_time) at time zone 'Europe/Oslo') as starts_at,
           (bk.id = o.booking_id) as is_link_booking
      from o
      join bookings bk on lower(bk.customer_email) = o.email
     where bk.date >= (now() at time zone 'Europe/Oslo')::date - 730
  )
  select coalesce(b.customer_first_name, split_part(b.customer_name, ' ', 1)),
         b.booking_ref, b.date, b.start_time, b.end_time, b.status::text,
         b.rejected_at is not null,
         sv.name, coalesce(nullif(sv.name_no, ''), sv.name), st.name,
         booking_addons_label(b.id),
         (select nullif(string_agg(coalesce(nullif(a.name_no, ''), ba.name_at_booking), ', '
                                   order by ba.created_at, ba.name_at_booking), '')
            from booking_addons ba left join addons a on a.id = ba.addon_id
           where ba.booking_id = b.id),
         b.expected_total, coalesce(b.expected_total_is_estimate, false), b.amount_charged,
         b.starts_at < now(),
         b.status in ('pending', 'confirmed') and b.starts_at > now(),
         extract(epoch from (b.starts_at - now())) / 3600.0 < pol.notice_hours,
         case when extract(epoch from (b.starts_at - now())) / 3600.0 >= pol.notice_hours then 0::numeric
              when b.expected_total is null then null
              else round(b.expected_total * pol.fee_percent / 100.0, 0) end,
         coalesce(b.expected_total_is_estimate, false),
         pol.notice_hours, b.cancellation_fee, coalesce(b.late_cancellation, false),
         b.is_link_booking
    from b
    cross join pol
    join services sv on sv.id = b.service_id
    join staff st on st.id = b.staff_id
   order by b.date desc, b.start_time desc
   limit 100;
$$;

revoke all on function get_my_appointments(text) from public, authenticated;
grant execute on function get_my_appointments(text) to anon;

-- Cancelling one of them from the list: any appointment booked with the same
-- email address as the link.
create or replace function cancel_my_appointment(p_token text, p_booking_ref text)
returns table(status text, late_cancellation boolean, cancellation_fee numeric)
language plpgsql security definer
set search_path = public
as $$
declare v_email text; v_id uuid;
begin
  select o.email into v_email from booking_link_owner(p_token) o;
  if v_email is null then raise exception 'This link does not work any more'; end if;

  select bk.id into v_id
    from bookings bk
   where lower(bk.booking_ref) = lower(trim(coalesce(p_booking_ref, '')))
     and lower(bk.customer_email) = v_email;
  if v_id is null then raise exception 'We could not find that appointment'; end if;

  return query select * from client_cancel_booking(v_id);
end; $$;

revoke all on function cancel_my_appointment(text, text) from public, authenticated;
grant execute on function cancel_my_appointment(text, text) to anon;

-- "Email me my link": ONE link, which opens the list. It is tied to her next
-- appointment, or her latest one if nothing is coming up. The email also
-- names what she has coming up. Each entry in "links" carries the same link,
-- so the email reads correctly before and after send-message is updated.
create or replace function request_booking_links(p_email text, p_lang text default 'no')
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_id text;
  v_first record;
  v_url text;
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

  -- Her next appointment...
  select b.id, b.customer_email,
         coalesce(b.customer_first_name, split_part(b.customer_name, ' ', 1)) as first_name,
         b.date, b.start_time
    into v_first
    from bookings b
   where lower(b.customer_email) = v_email
     and b.status in ('pending', 'confirmed')
     and (b.date + b.start_time) at time zone 'Europe/Oslo' > now()
   order by b.date, b.start_time
   limit 1;
  -- ...or, with nothing coming up, the latest one she has had.
  if not found then
    select b.id, b.customer_email,
           coalesce(b.customer_first_name, split_part(b.customer_name, ' ', 1)) as first_name,
           b.date, b.start_time
      into v_first
      from bookings b
     where lower(b.customer_email) = v_email
       and b.date >= (now() at time zone 'Europe/Oslo')::date - 730
     order by b.date desc, b.start_time desc
     limit 1;
    if not found then return; end if;
  end if;

  v_url := issue_booking_link(v_first.id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'date', to_char(x.date, 'YYYY-MM-DD'), 'startTime', to_char(x.start_time, 'HH24:MI'),
           'serviceName', x.service_name, 'serviceNameNo', x.service_name_no,
           'staffName', x.staff_name, 'url', v_url)
         order by x.date, x.start_time), '[]'::jsonb)
    into v_links
    from (select b.date, b.start_time, sv.name as service_name,
                 coalesce(nullif(sv.name_no, ''), sv.name) as service_name_no, st.name as staff_name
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
            'manageUrl', v_url,
            'links', v_links),
          now(), 'pending');

  -- Straight away rather than at the next 5-minute run: she is waiting for it.
  perform drain_message_outbox();
end; $$;

revoke all on function request_booking_links(text, text) from public, authenticated;
grant execute on function request_booking_links(text, text) to anon;

-- ═══ CHECK ═══
-- Four "true" means everything above is in place.
select
  exists (select 1 from information_schema.columns
           where table_name = 'bookings' and column_name = 'lang')              as booking_language,
  exists (select 1 from pg_proc where proname = 'set_booking_language')         as language_from_page,
  pg_get_constraintdef((select oid from pg_constraint where conname = 'hano_alerts_kind_check'))
    like '%late_cancelled%'                                                     as late_cancel_email,
  exists (select 1 from pg_proc where proname = 'get_my_appointments')
    and exists (select 1 from pg_proc where proname = 'cancel_my_appointment')  as all_appointments;
