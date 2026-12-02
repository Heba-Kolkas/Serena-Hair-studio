-- ── THE HANO LIST, ITS DAILY EMAIL, AND NO MONEY IN THIS SYSTEM ──
-- Decided 2 December 2026: this site is the salon's one diary (online
-- bookings, and the Instagram / WhatsApp / phone ones added in the staff
-- panel). Hano is the till. The day before, someone types the next day's
-- appointments into Hano - Hano texts the reminder and takes the payment,
-- the receipt, the Z report, Tripletex and any fee. So this system:
--   * keeps a "Hano list": which appointments are already in Hano, and which
--     changed after they were put there;
--   * emails the salon that list at 16:00 on working days, and an alert
--     when something on a list that has gone out changes afterwards;
--   * stops asking for amounts and stops invoicing fees.

-- ── 1. WHAT IS ALREADY IN HANO ──
alter table bookings add column if not exists hano_added_at   timestamptz;
alter table bookings add column if not exists hano_changed_at timestamptz;
alter table bookings add column if not exists hano_change     text;

-- Something changed on an appointment that is already in Hano: Hano still
-- shows the old version (and would text the old time). Flag it until someone
-- ticks it again. Most significant change wins: cancelled > moved > edited.
create or replace function tg_booking_hano_watch()
returns trigger language plpgsql as $$
declare v_kind text;
begin
  -- The tick itself, never a change to flag.
  if new.hano_added_at is distinct from old.hano_added_at then return new; end if;
  if old.hano_added_at is null then return new; end if;

  if new.status = 'cancelled' and old.status <> 'cancelled' then
    v_kind := 'cancelled';
  elsif new.date <> old.date or new.start_time <> old.start_time or new.staff_id <> old.staff_id then
    v_kind := 'moved';
  elsif new.service_id <> old.service_id or new.end_time <> old.end_time
     or new.customer_name <> old.customer_name or new.customer_phone <> old.customer_phone then
    v_kind := 'edited';
  end if;

  if v_kind is not null then
    new.hano_changed_at := now();
    new.hano_change := case
      when v_kind = 'cancelled' or old.hano_change = 'cancelled' then 'cancelled'
      when v_kind = 'moved' or old.hano_change = 'moved' then 'moved'
      else 'edited' end;
  end if;
  return new;
end; $$;

create or replace trigger booking_hano_watch
  before update on bookings
  for each row execute function tg_booking_hano_watch();

-- ── 2. WHICH DAYS HAVE GONE OUT, AND WHAT CHANGED SINCE ──
-- A row is written the moment a day's list is picked up for sending (claimed),
-- so a booking made a second later already counts as "after the list" and
-- gets an alert instead of falling between the two.
create table if not exists hano_digest_log (
  target_date  date primary key,
  claimed_at   timestamptz not null default now(),
  sent_at      timestamptz,
  recipient    text,
  appointments int not null default 0
);
alter table hano_digest_log enable row level security;  -- no policies: service role only

create table if not exists hano_alerts (
  id               uuid primary key default gen_random_uuid(),
  booking_id       uuid references bookings(id) on delete cascade,
  kind             text not null check (kind in ('new', 'moved', 'cancelled', 'edited')),
  appointment_date date not null,
  detail           text not null,
  created_at       timestamptz not null default now(),
  sent_at          timestamptz
);
alter table hano_alerts enable row level security;      -- no policies: service role only

insert into app_settings (key, value) values ('hano_email', 'info@studioserena.no')
  on conflict (key) do nothing;
insert into app_settings (key, value) values ('hano_digest_hour', '16')
  on conflict (key) do nothing;

-- Every day after p_today up to and including the next day the salon is open.
-- Friday's list therefore covers Saturday, Sunday and Monday - anything booked
-- on a closed day (Hadi can open one) is not skipped.
create or replace function hano_upcoming_dates(p_today date)
returns date[] language sql stable security definer set search_path = public as $$
  with d as (select (p_today + i)::date as day from generate_series(1, 14) as i),
       fo as (select min(d.day) as first_open
                from d join business_hours bh on bh.weekday = extract(dow from d.day)::int
               where not bh.closed)
  select array_agg(d.day order by d.day) from d, fo where d.day <= fo.first_open;
$$;

create or replace function hano_line(b bookings)
returns text language sql stable security definer set search_path = public as $$
  select b.customer_name || ' · ' || sv.name
         || coalesce(' + ' || booking_addons_label(b.id), '')
         || ' · ' || st.name || ' · '
         || to_char(b.date, 'Dy DD Mon') || ' ' || to_char(b.start_time, 'HH24:MI')
    from services sv, staff st
   where sv.id = b.service_id and st.id = b.staff_id;
$$;

create or replace function tg_booking_hano_alert()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'Europe/Oslo')::date;
  v_old_listed boolean := false;
  v_new_listed boolean;
begin
  select exists (select 1 from hano_digest_log where target_date = new.date) into v_new_listed;

  if tg_op = 'INSERT' then
    if new.date >= v_today and new.status not in ('pending', 'cancelled') and v_new_listed then
      insert into hano_alerts (booking_id, kind, appointment_date, detail)
      values (new.id, 'new', new.date, hano_line(new));
    end if;
    return new;
  end if;

  select exists (select 1 from hano_digest_log where target_date = old.date) into v_old_listed;

  -- A request the salon has just accepted is a new appointment as far as
  -- Hano is concerned.
  if old.status = 'pending' and new.status = 'confirmed' then
    if new.date >= v_today and v_new_listed then
      insert into hano_alerts (booking_id, kind, appointment_date, detail)
      values (new.id, 'new', new.date, hano_line(new));
    end if;
    return new;
  end if;
  if old.status = 'pending' then return new; end if;  -- never was on a list

  if new.status = 'cancelled' and old.status <> 'cancelled' then
    if old.date >= v_today and (old.hano_added_at is not null or v_old_listed) then
      insert into hano_alerts (booking_id, kind, appointment_date, detail)
      values (new.id, 'cancelled', old.date, hano_line(old));
    end if;
  elsif new.date <> old.date or new.start_time <> old.start_time or new.staff_id <> old.staff_id then
    if greatest(old.date, new.date) >= v_today
       and (old.hano_added_at is not null or v_old_listed or v_new_listed) then
      insert into hano_alerts (booking_id, kind, appointment_date, detail)
      values (new.id, 'moved', old.date, hano_line(old) || '  →  ' || hano_line(new));
    end if;
  elsif new.service_id <> old.service_id or new.end_time <> old.end_time then
    if old.date >= v_today and (old.hano_added_at is not null or v_old_listed) then
      insert into hano_alerts (booking_id, kind, appointment_date, detail)
      values (new.id, 'edited', old.date, hano_line(old) || '  →  ' || hano_line(new));
    end if;
  end if;
  return new;
end; $$;

create or replace trigger booking_hano_alert
  after insert or update on bookings
  for each row execute function tg_booking_hano_alert();

-- ── 3. THE STAFF PANEL'S HANO LIST ──
create or replace function staff_hano_list(p_pin text, p_date date)
returns table (
  id uuid, date date, start_time time, end_time time, status booking_status,
  staff_id uuid, staff_name text, customer_name text, customer_phone text,
  service_name text, addons text, notes text, booking_ref text,
  hano_added_at timestamptz, hano_changed_at timestamptz, hano_change text,
  created_at timestamptz
) language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
  select b.id, b.date, b.start_time, b.end_time, b.status,
         st.id, st.name, b.customer_name, b.customer_phone,
         sv.name, booking_addons_label(b.id), b.notes, b.booking_ref,
         b.hano_added_at, b.hano_changed_at, b.hano_change, b.created_at
    from bookings b
    join staff st on st.id = b.staff_id
    join services sv on sv.id = b.service_id
   where b.date = p_date
     and (b.status not in ('cancelled', 'pending')
          or (b.status = 'cancelled' and b.hano_added_at is not null))
   order by st.sort_order, b.start_time;
end; $$;
grant execute on function staff_hano_list to anon;

-- Tick (in Hano), re-tick (updated in Hano), or untick. Unticking a cancelled
-- one means "removed from Hano" and drops it off the list.
create or replace function staff_set_hano(p_pin text, p_booking_id uuid, p_added boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  update bookings
     set hano_added_at = case when p_added then now() else null end,
         hano_changed_at = null, hano_change = null
   where id = p_booking_id;
end; $$;
grant execute on function staff_set_hano to anon;

-- For the menu badge and the list's default day.
create or replace function staff_hano_status(p_pin text)
returns table (next_dates date[], needs_update int, not_added int)
language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Europe/Oslo')::date; v_dates date[];
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  v_dates := hano_upcoming_dates(v_today);
  return query
  select v_dates,
         (select count(*)::int from bookings b
           where b.date >= v_today and b.hano_added_at is not null and b.hano_changed_at is not null),
         (select count(*)::int from bookings b
           where (b.date = v_today or b.date = any(v_dates))
             and b.status not in ('cancelled', 'pending') and b.hano_added_at is null);
end; $$;
grant execute on function staff_hano_status to anon;

-- ── 4. THE EMAIL (called by the hano-mail Edge Function, service role only) ──
create or replace function hano_mail_due()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_now   timestamp := now() at time zone 'Europe/Oslo';
  v_today date := (now() at time zone 'Europe/Oslo')::date;
  v_hour  int := coalesce((select value::int from app_settings where key = 'hano_digest_hour'), 16);
  v_open  boolean;
  v_dates date[];
  v_digest jsonb;
  v_alerts jsonb;
begin
  select not closed into v_open from business_hours where weekday = extract(dow from v_today)::int;

  if coalesce(v_open, false) and extract(hour from v_now) >= v_hour then
    select array_agg(d order by d) into v_dates
      from unnest(hano_upcoming_dates(v_today)) as d
     where not exists (select 1 from hano_digest_log l where l.target_date = d);
    if v_dates is not null then
      insert into hano_digest_log (target_date) select unnest(v_dates) on conflict do nothing;
      select jsonb_build_object(
               'dates', to_jsonb(v_dates),
               'rows', coalesce(jsonb_agg(jsonb_build_object(
                  'date', b.date, 'start', to_char(b.start_time, 'HH24:MI'), 'end', to_char(b.end_time, 'HH24:MI'),
                  'staff', st.name, 'client', b.customer_name, 'phone', b.customer_phone,
                  'service', sv.name, 'addons', booking_addons_label(b.id), 'notes', b.notes,
                  'ref', upper(b.booking_ref))
                  order by b.date, st.sort_order, b.start_time), '[]'::jsonb))
        into v_digest
        from bookings b
        join staff st on st.id = b.staff_id
        join services sv on sv.id = b.service_id
       where b.date = any(v_dates) and b.status not in ('cancelled', 'pending');
      if v_digest is null then
        v_digest := jsonb_build_object('dates', to_jsonb(v_dates), 'rows', '[]'::jsonb);
      end if;
    end if;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'kind', a.kind, 'date', a.appointment_date, 'detail', a.detail)
           order by a.created_at), '[]'::jsonb)
    into v_alerts
    from hano_alerts a where a.sent_at is null;

  return jsonb_build_object(
    'email', (select value from app_settings where key = 'hano_email'),
    'site', get_site_url(),
    'digest', v_digest,
    'alerts', v_alerts);
end; $$;

-- The next list as it stands right now, without claiming anything - for the
-- "send me a test" email. The real one still goes at 16:00.
create or replace function hano_mail_preview()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_dates date[] := hano_upcoming_dates((now() at time zone 'Europe/Oslo')::date);
begin
  return jsonb_build_object(
    'email', (select value from app_settings where key = 'hano_email'),
    'site', get_site_url(),
    'digest', jsonb_build_object(
      'dates', to_jsonb(coalesce(v_dates, '{}'::date[])),
      'rows', (select coalesce(jsonb_agg(jsonb_build_object(
                  'date', b.date, 'start', to_char(b.start_time, 'HH24:MI'), 'end', to_char(b.end_time, 'HH24:MI'),
                  'staff', st.name, 'client', b.customer_name, 'phone', b.customer_phone,
                  'service', sv.name, 'addons', booking_addons_label(b.id), 'notes', b.notes,
                  'ref', upper(b.booking_ref))
                  order by b.date, st.sort_order, b.start_time), '[]'::jsonb)
                 from bookings b
                 join staff st on st.id = b.staff_id
                 join services sv on sv.id = b.service_id
                where b.date = any(v_dates) and b.status not in ('cancelled', 'pending'))),
    'alerts', '[]'::jsonb);
end; $$;

create or replace function hano_mail_sent(p_dates date[], p_alert_ids uuid[], p_recipient text, p_count int)
returns void language sql security definer set search_path = public as $$
  update hano_digest_log set sent_at = now(), recipient = p_recipient, appointments = coalesce(p_count, 0)
   where target_date = any(coalesce(p_dates, '{}'::date[]));
  update hano_alerts set sent_at = now() where id = any(coalesce(p_alert_ids, '{}'::uuid[]));
$$;

-- The send failed: release the claim so the next run tries again.
create or replace function hano_mail_failed(p_dates date[])
returns void language sql security definer set search_path = public as $$
  delete from hano_digest_log
   where target_date = any(coalesce(p_dates, '{}'::date[])) and sent_at is null;
$$;

revoke all on function hano_mail_due() from public, anon, authenticated;
revoke all on function hano_mail_sent(date[], uuid[], text, int) from public, anon, authenticated;
revoke all on function hano_mail_failed(date[]) from public, anon, authenticated;
revoke all on function hano_upcoming_dates(date) from public, anon, authenticated;
revoke all on function hano_line(bookings) from public, anon, authenticated;
revoke all on function hano_mail_preview() from public, anon, authenticated;
grant execute on function hano_mail_preview() to service_role;
grant execute on function hano_mail_due() to service_role;
grant execute on function hano_mail_sent(date[], uuid[], text, int) to service_role;
grant execute on function hano_mail_failed(date[]) to service_role;

-- Every ten minutes: the Edge Function sends what is due (the 16:00 list once
-- a day, alerts whenever there are any) and does nothing otherwise. Same
-- vault secrets the message outbox already uses.
create or replace function hano_mail_tick()
returns void language plpgsql security definer set search_path = public as $$
declare v_anon text; v_key text;
begin
  select decrypted_secret into v_anon from vault.decrypted_secrets where name = 'outbox_anon_key';
  select decrypted_secret into v_key  from vault.decrypted_secrets where name = 'outbox_secret';
  if v_anon is null or v_key is null then
    raise warning 'hano-mail secrets missing from vault - skipping';
    return;
  end if;
  perform net.http_post(
    url := 'https://drejwxijygwwhnfpgxvl.supabase.co/functions/v1/hano-mail',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_anon,
      'x-outbox-key', v_key),
    body := '{"action":"tick"}'::jsonb);
end; $$;
revoke all on function hano_mail_tick() from public, anon, authenticated;

-- Sends a [Test] copy of the next list right now: `select hano_mail_test();`
create or replace function hano_mail_test()
returns void language plpgsql security definer set search_path = public as $$
declare v_anon text; v_key text;
begin
  select decrypted_secret into v_anon from vault.decrypted_secrets where name = 'outbox_anon_key';
  select decrypted_secret into v_key  from vault.decrypted_secrets where name = 'outbox_secret';
  perform net.http_post(
    url := 'https://drejwxijygwwhnfpgxvl.supabase.co/functions/v1/hano-mail',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_anon,
      'x-outbox-key', v_key),
    body := '{"action":"test"}'::jsonb);
end; $$;
revoke all on function hano_mail_test() from public, anon, authenticated;

select cron.schedule('hano-mail', '*/10 * * * *', 'select hano_mail_tick()');

-- ── 5. NO MONEY IN THIS SYSTEM ──
-- "Done" without an amount: the payment is taken in Hano. Any staff PIN.
create or replace function staff_complete_booking(p_pin text, p_booking_id uuid)
returns bookings language plpgsql security definer set search_path = public as $$
declare v_booking bookings;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  update bookings set status = 'completed'
   where id = p_booking_id and status in ('confirmed', 'arrived')
  returning * into v_booking;
  if v_booking.id is null then raise exception 'This appointment cannot be marked done'; end if;
  return v_booking;
end; $$;
grant execute on function staff_complete_booking to anon;

-- A fee charged in Hano. The panel has called this since 0019 but it was
-- never created; now it is the only way a fee gets settled here.
create or replace function staff_settle_cancellation_fee(p_pin text, p_booking_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  update bookings
     set cancellation_fee_settled = true, cancellation_fee_settled_at = now()
   where id = p_booking_id and (late_cancellation or status = 'no_show');
end; $$;
grant execute on function staff_settle_cancellation_fee to anon;

-- The fees list: "charged in Hano" now closes a fee too. Return type grows by
-- two columns, so the function is dropped and recreated.
drop function if exists staff_fee_decisions(text, text);
create function staff_fee_decisions(p_pin text, p_view text default 'pending')
returns table (
  booking_id uuid, customer_name text, customer_phone text, customer_email text,
  sms_consent boolean, service_name text, staff_name text, appointment_date date,
  start_time time, reason text, hours_notice numeric, cancellation_fee numeric,
  fee_is_estimate boolean, expected_total numeric, fee_waived boolean,
  invoice_id uuid, invoice_status text, invoice_amount numeric,
  invoice_sent_at timestamptz, cancelled_at timestamptz,
  fee_settled boolean, fee_settled_at timestamptz
) language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
  select
    b.id, b.customer_name, b.customer_phone, b.customer_email, coalesce(b.sms_consent, false),
    sv.name, st.name, b.date, b.start_time,
    case when b.status = 'no_show' then 'no_show' else 'late_cancellation' end,
    case when b.status = 'no_show' or b.cancelled_at is null then null
         else round(extract(epoch from (((b.date + b.start_time) at time zone 'Europe/Oslo') - b.cancelled_at)) / 3600.0, 1)
    end,
    b.cancellation_fee, coalesce(b.expected_total_is_estimate, false), b.expected_total,
    coalesce(b.cancellation_fee_waived, false),
    i.id, i.status, i.amount, i.sent_at, b.cancelled_at,
    coalesce(b.cancellation_fee_settled, false), b.cancellation_fee_settled_at
  from bookings b
  join services sv on sv.id = b.service_id
  join staff st on st.id = b.staff_id
  left join invoices i on i.booking_id = b.id and i.status in ('unpaid', 'paid')
  where (b.late_cancellation or b.status = 'no_show')
    and case
          when p_view = 'history' then
            (coalesce(b.cancellation_fee_waived, false) or i.id is not null or coalesce(b.cancellation_fee_settled, false))
          else
            (not coalesce(b.cancellation_fee_waived, false) and i.id is null and not coalesce(b.cancellation_fee_settled, false))
        end
  order by b.date desc, b.start_time desc;
end; $$;
grant execute on function staff_fee_decisions to anon;
