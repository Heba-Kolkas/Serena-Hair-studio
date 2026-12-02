-- 0064 - A private test link, a change history for every appointment, the
-- appointment book protected from deletion, "forget this client" made to fit
-- the bookkeeping rules, and the staff list (personalliste).
--
-- Run it whole in the Supabase SQL editor. The last statement prints the
-- private test link.

begin;

-- ── 0. NEW FUNCTIONS START CLOSED ──
-- 0063 removed the anon/authenticated grant Supabase adds to new functions in
-- the public schema, but Postgres itself still lets PUBLIC (everyone) run any
-- new function, and a per-schema rule cannot take that away. This one can.
-- Every function below that the site needs is granted to anon by name.
alter default privileges for role postgres revoke execute on functions from public;


-- ── 1. THE PRIVATE TEST LINK ──
-- Online booking stays shut for everyone. A booking only gets through with the
-- secret in the link, and it is marked as a test: labelled TEST in the panel,
-- kept off the Hano list and its emails, and removable in one go.
alter table bookings add column if not exists is_test boolean not null default false;

insert into app_settings (key, value)
values ('test_pass', replace(gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- book_appointment_test switches this on for its own transaction only.
create or replace function tg_booking_mark_test()
returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('app.test_booking', true), '') = 'on' then
    new.is_test := true;
    new.notes := 'TEST BOOKING' || case when coalesce(new.notes, '') <> '' then ' · ' || new.notes else '' end;
  end if;
  return new;
end; $$;
create or replace trigger booking_mark_test
  before insert on bookings
  for each row execute function tg_booking_mark_test();

create or replace function test_pass_ok(p_pass text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(length(p_pass) >= 24, false)
     and exists (select 1 from app_settings where key = 'test_pass' and value = p_pass);
$$;

-- The page asks once on arrival, to say "this test link is not valid" early.
create or replace function verify_test_pass(p_pass text)
returns boolean language sql stable security definer set search_path = public as $$
  select test_pass_ok(p_pass);
$$;
grant execute on function verify_test_pass(text) to anon;

create or replace function book_appointment_test(
  p_test_pass text,
  p_service_id uuid, p_staff_id uuid, p_date date, p_start_time time,
  p_customer_name text, p_customer_email text, p_customer_phone text,
  p_notes text, p_addon_ids uuid[], p_terms_version integer,
  p_first_name text, p_last_name text, p_instagram text, p_sms_consent boolean)
returns bookings language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_row bookings;
begin
  if not test_pass_ok(p_test_pass) then raise exception 'This test link is not valid'; end if;
  perform set_config('app.test_booking', 'on', true);
  select b.id into v_id from book_appointment(
    p_service_id, p_staff_id, p_date, p_start_time, p_customer_name, p_customer_email,
    p_customer_phone, p_notes, p_addon_ids, p_terms_version, p_first_name, p_last_name,
    p_instagram, p_sms_consent) b;
  perform set_config('app.test_booking', '', true);
  select * into v_row from bookings where id = v_id;
  return v_row;
end; $$;
grant execute on function book_appointment_test(text, uuid, uuid, date, time, text, text, text, text, uuid[], integer, text, text, text, boolean) to anon;

-- Test bookings are the only appointments that can ever be deleted (see 3).
create or replace function clear_test_bookings(p_test_pass text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_count int;
begin
  if not test_pass_ok(p_test_pass) then raise exception 'This test link is not valid'; end if;
  delete from bookings where is_test;
  get diagnostics v_count = row_count;
  return v_count;
end; $$;
grant execute on function clear_test_bookings(text) to anon;


-- ── 2. CHANGE HISTORY FOR EVERY APPOINTMENT ──
-- Every booking, move, change of service or stylist, status change and edit is
-- written down with the time it happened, and nothing in it is ever changed.
-- Contact details are recorded as "changed", never copied, so the history
-- holds no phone numbers or emails that "forget this client" would miss.
create table if not exists booking_changes (
  id          bigserial primary key,
  booking_id  uuid not null references bookings(id) on delete cascade,
  changed_at  timestamptz not null default now(),
  kind        text not null,
  detail      jsonb not null default '{}'::jsonb
);
create index if not exists booking_changes_booking on booking_changes (booking_id, changed_at);
alter table booking_changes enable row level security;  -- no policies: read through staff_booking_changes only

create or replace function tg_booking_changes()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  d jsonb := '{}'::jsonb;
  v_reason text := nullif(current_setting('app.change_reason', true), '');
  v_kind text;
begin
  if tg_op = 'INSERT' then
    insert into booking_changes (booking_id, kind, detail)
    values (new.id, 'created', jsonb_build_object(
      'source', case when new.is_test then 'test link'
                     when new.terms_version is not null then 'online'
                     else 'staff' end,
      'date', new.date,
      'start', to_char(new.start_time, 'HH24:MI'),
      'end', to_char(new.end_time, 'HH24:MI'),
      'stylist', (select name from staff where id = new.staff_id),
      'service', (select name from services where id = new.service_id),
      'status', new.status));
    return new;
  end if;

  if new.date is distinct from old.date then
    d := d || jsonb_build_object('date', jsonb_build_array(old.date, new.date)); end if;
  if new.start_time is distinct from old.start_time then
    d := d || jsonb_build_object('start', jsonb_build_array(to_char(old.start_time, 'HH24:MI'), to_char(new.start_time, 'HH24:MI'))); end if;
  if new.end_time is distinct from old.end_time then
    d := d || jsonb_build_object('end', jsonb_build_array(to_char(old.end_time, 'HH24:MI'), to_char(new.end_time, 'HH24:MI'))); end if;
  if new.staff_id is distinct from old.staff_id then
    d := d || jsonb_build_object('stylist', jsonb_build_array(
      (select name from staff where id = old.staff_id), (select name from staff where id = new.staff_id))); end if;
  if new.service_id is distinct from old.service_id then
    d := d || jsonb_build_object('service', jsonb_build_array(
      (select name from services where id = old.service_id), (select name from services where id = new.service_id))); end if;
  if new.status is distinct from old.status then
    d := d || jsonb_build_object('status', jsonb_build_array(old.status, new.status)); end if;
  if new.customer_name is distinct from old.customer_name then
    d := d || jsonb_build_object('customer_name', jsonb_build_array(old.customer_name, new.customer_name)); end if;
  if new.customer_phone is distinct from old.customer_phone then
    d := d || jsonb_build_object('customer_phone', 'changed'); end if;
  if new.customer_email is distinct from old.customer_email then
    d := d || jsonb_build_object('customer_email', 'changed'); end if;
  if new.notes is distinct from old.notes then
    d := d || jsonb_build_object('notes', 'changed'); end if;
  if new.cancellation_fee is distinct from old.cancellation_fee then
    d := d || jsonb_build_object('fee', jsonb_build_array(old.cancellation_fee, new.cancellation_fee)); end if;
  if new.cancellation_fee_waived is distinct from old.cancellation_fee_waived then
    d := d || jsonb_build_object('fee_waived', new.cancellation_fee_waived); end if;
  if new.cancellation_fee_settled is distinct from old.cancellation_fee_settled then
    d := d || jsonb_build_object('fee_settled', new.cancellation_fee_settled); end if;

  if d = '{}'::jsonb then return new; end if;   -- e.g. only the Hano tick changed

  v_kind := coalesce(v_reason,
    case when d ? 'status' then 'status'
         when d ?| array['date', 'start', 'stylist'] then 'moved'
         when d ? 'service' then 'service'
         when d ? 'end' then 'time'
         when d ?| array['fee', 'fee_waived', 'fee_settled'] then 'fee'
         else 'details' end);
  insert into booking_changes (booking_id, kind, detail) values (new.id, v_kind, d);
  return new;
end; $$;
create or replace trigger booking_changes_log
  after insert or update on bookings
  for each row execute function tg_booking_changes();

-- Add-ons are what was booked too. Those written in the same transaction as
-- the booking itself are part of "created", not a change.
create or replace function tg_booking_addon_changes()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_booking uuid := coalesce(new.booking_id, old.booking_id);
begin
  if not exists (select 1 from bookings where id = v_booking and created_at < now()) then
    return null;   -- booked in this same transaction, or the booking is being deleted
  end if;
  insert into booking_changes (booking_id, kind, detail)
  values (v_booking, 'addons',
          case when tg_op = 'INSERT' then jsonb_build_object('added', new.name_at_booking)
               else jsonb_build_object('removed', old.name_at_booking) end);
  return null;
end; $$;
create or replace trigger booking_addon_changes_log
  after insert or delete on booking_addons
  for each row execute function tg_booking_addon_changes();

-- Appointments made before today get their "booked" line from what is known.
insert into booking_changes (booking_id, changed_at, kind, detail)
select b.id, b.created_at, 'created', jsonb_build_object(
         'source', case when b.terms_version is not null then 'online' else 'staff' end,
         'date', b.date, 'start', to_char(b.start_time, 'HH24:MI'), 'end', to_char(b.end_time, 'HH24:MI'),
         'stylist', st.name, 'service', sv.name, 'status', b.status,
         'before_history', true)
  from bookings b
  left join staff st on st.id = b.staff_id
  left join services sv on sv.id = b.service_id
 where not exists (select 1 from booking_changes c where c.booking_id = b.id);

create or replace function staff_booking_changes(p_pin text, p_booking_id uuid)
returns table (changed_at timestamptz, kind text, detail jsonb)
language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
  select c.changed_at, c.kind, c.detail from booking_changes c
   where c.booking_id = p_booking_id order by c.changed_at, c.id;
end; $$;
grant execute on function staff_booking_changes(text, uuid) to anon;


-- ── 3. THE APPOINTMENT BOOK IS NEVER DELETED FROM ──
-- The bookkeeping rules want every appointment, including the ones that did
-- not happen, kept five years. Nothing in the site deletes one; this makes
-- sure nothing else can either (the dashboard's table editor included).
-- Cancel instead. Test bookings are the exception.
create or replace function tg_booking_keep()
returns trigger language plpgsql as $$
begin
  if old.is_test then return old; end if;
  raise exception 'Appointments are kept for the books and cannot be deleted. Cancel it instead.';
end; $$;
create or replace trigger booking_keep
  before delete on bookings
  for each row execute function tg_booking_keep();


-- ── 4. "FORGET THIS CLIENT" AND THE 5-YEAR CLEAN-UP ──
-- The bookkeeping rules need each appointment's time, client name, treatment
-- and stylist kept for five years after the end of its year. Contact details
-- and notes are not needed for that. So a request to be forgotten now removes
-- her email, phone, Instagram and notes everywhere at once, and the name too
-- on appointments old enough; on newer ones the name stays until they are
-- (GDPR allows keeping what the law requires). The monthly clean-up below
-- then removes names as appointments pass the five years.
create or replace function bookkeeping_cutoff()
returns date language sql stable as $$
  select make_date(extract(year from (now() at time zone 'Europe/Oslo'))::int - 5, 1, 1);
$$;

create or replace function admin_forget_client(p_pin text, p_email text)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_email  text := lower(trim(coalesce(p_email, '')));
  v_cutoff date := bookkeeping_cutoff();
  v_phones text[];
  v_count  int;
begin
  if not is_owner_pin(p_pin) then raise exception 'Invalid owner PIN'; end if;
  if v_email = '' then raise exception 'An email address is required'; end if;

  select array_agg(distinct phone_key(customer_phone)) filter (where coalesce(phone_key(customer_phone), '') <> '')
    into v_phones
    from bookings where lower(customer_email) = v_email;

  perform set_config('app.change_reason', 'erased', true);
  update bookings set
    customer_email = '',
    customer_phone = '',
    customer_instagram = null,
    notes = null,
    customer_name       = case when date < v_cutoff then 'Slettet' else customer_name end,
    customer_first_name = case when date < v_cutoff then null else customer_first_name end,
    customer_last_name  = case when date < v_cutoff then null else customer_last_name end
  where lower(customer_email) = v_email;
  get diagnostics v_count = row_count;
  perform set_config('app.change_reason', '', true);

  update booking_changes c set detail = c.detail - 'customer_name'
    from bookings b
   where b.id = c.booking_id and b.customer_name = 'Slettet' and c.detail ? 'customer_name';

  delete from waitlist_entries
   where lower(customer_email) = v_email
      or (v_phones is not null and phone_key(customer_phone) = any(v_phones));
  update message_outbox set email = null where lower(email) = v_email;
  if v_phones is not null then
    update message_outbox set phone = null where phone_key(phone) = any(v_phones);
    update sent_messages set recipient = '' where phone_key(recipient) = any(v_phones);
    delete from client_notes where phone_key = any(v_phones);
  end if;
  update sent_messages set recipient = '' where lower(recipient) = v_email;

  insert into activity_log (action, detail)
  values ('client_data_deleted', format(
    'Erasure request: contact details removed from %s appointments; names kept on those from %s on (bookkeeping rules)',
    v_count, to_char(v_cutoff, 'YYYY')));
  return v_count;
end; $$;
grant execute on function admin_forget_client(text, text) to anon;

create or replace function purge_old_customer_data()
returns int language plpgsql security definer set search_path = public as $$
declare v_count int; v_cutoff date := bookkeeping_cutoff();
begin
  perform set_config('app.change_reason', 'erased', true);
  update bookings set
    customer_name = 'Slettet', customer_first_name = null, customer_last_name = null,
    customer_email = '', customer_phone = '', customer_instagram = null, notes = null
  where date < v_cutoff and customer_name <> 'Slettet';
  get diagnostics v_count = row_count;
  perform set_config('app.change_reason', '', true);
  update booking_changes c set detail = c.detail - 'customer_name'
    from bookings b
   where b.id = c.booking_id and b.date < v_cutoff and c.detail ? 'customer_name';
  if v_count > 0 then
    insert into activity_log (action, detail)
    values ('client_data_deleted', format('5-year clean-up: %s appointments anonymised', v_count));
  end if;
  return v_count;
end; $$;
-- It was written in 0006 but never put on a schedule.
select cron.schedule('purge-old-client-data', '15 3 1 * *', 'select purge_old_customer_data()');


-- ── 5. TEST BOOKINGS STAY OUT OF HANO ──
-- Small edits to the Hano functions from 0061, made in place so the rest of
-- each stays exactly as it is. Each anchor must be found, or nothing changes.
create or replace function pg_temp.patch_fn(p_fn regprocedure, p_from text, p_to text)
returns void language plpgsql as $$
declare v_def text := pg_get_functiondef(p_fn);
begin
  if position(p_from in v_def) = 0 then
    raise exception 'Could not find the text to change in %: %', p_fn, p_from;
  end if;
  execute replace(v_def, p_from, p_to);
end; $$;

select pg_temp.patch_fn('tg_booking_hano_alert()'::regprocedure,
  'select exists (select 1 from hano_digest_log where target_date = new.date) into v_new_listed;',
  'if new.is_test then return new; end if;  select exists (select 1 from hano_digest_log where target_date = new.date) into v_new_listed;');
select pg_temp.patch_fn('staff_hano_list(text, date)'::regprocedure,
  'where b.date = p_date',
  'where b.date = p_date and not b.is_test');
select pg_temp.patch_fn('staff_hano_status(text)'::regprocedure,
  'where b.date >= v_today and b.hano_added_at is not null',
  'where not b.is_test and b.date >= v_today and b.hano_added_at is not null');
select pg_temp.patch_fn('staff_hano_status(text)'::regprocedure,
  'where (b.date = v_today or b.date = any(v_dates))',
  'where not b.is_test and (b.date = v_today or b.date = any(v_dates))');
select pg_temp.patch_fn('hano_mail_due()'::regprocedure,
  'where b.date = any(v_dates) and b.status not in',
  'where b.date = any(v_dates) and not b.is_test and b.status not in');
select pg_temp.patch_fn('hano_mail_preview()'::regprocedure,
  'where b.date = any(v_dates) and b.status not in',
  'where b.date = any(v_dates) and not b.is_test and b.status not in');


-- ── 6. THE STAFF LIST (PERSONALLISTE) ──
-- Everyone who works for Salon Serena AS signs in when they start and out
-- when they finish, in the staff panel. Each line keeps the time it was
-- actually recorded, so a time entered afterwards shows as such. Lines are
-- never changed or deleted: a wrong one is struck out with a reason and a
-- right one added. Each person appears by name and a short code; the owner
-- keeps the paper key from codes to ID numbers. Kept 3 1/2 years.
alter table staff add column if not exists on_staff_list boolean not null default false;
alter table staff add column if not exists staff_list_code text;
create unique index if not exists staff_list_code_unique on staff (staff_list_code) where staff_list_code is not null;

create table if not exists staff_attendance (
  id                 bigserial primary key,
  staff_id           uuid not null references staff(id),
  started_at         timestamptz not null,
  ended_at           timestamptz,
  start_recorded_at  timestamptz not null default now(),
  end_recorded_at    timestamptz,
  start_note         text,
  end_note           text,
  voided_at          timestamptz,
  void_reason        text,
  constraint staff_attendance_order check (ended_at is null or ended_at > started_at)
);
create index if not exists staff_attendance_staff_start on staff_attendance (staff_id, started_at);
create unique index if not exists staff_attendance_one_open on staff_attendance (staff_id) where ended_at is null and voided_at is null;
alter table staff_attendance enable row level security;  -- no policies: only through the functions below

create or replace function tg_staff_attendance_keep()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'The staff list is kept for 3 1/2 years; lines cannot be deleted. Strike it out instead.';
  end if;
  if new.staff_id is distinct from old.staff_id or new.started_at is distinct from old.started_at
     or new.start_recorded_at is distinct from old.start_recorded_at or new.start_note is distinct from old.start_note
     or (old.ended_at is not null and (new.ended_at is distinct from old.ended_at
         or new.end_note is distinct from old.end_note or new.end_recorded_at is distinct from old.end_recorded_at))
     or (old.voided_at is not null and (new.voided_at is distinct from old.voided_at
         or new.void_reason is distinct from old.void_reason)) then
    raise exception 'Staff list lines cannot be changed. Strike it out and add a new one.';
  end if;
  if old.ended_at is null and new.ended_at is not null then new.end_recorded_at := now(); end if;
  if old.voided_at is null and new.voided_at is not null then new.voided_at := now(); end if;
  return new;
end; $$;
create or replace trigger staff_attendance_keep
  before update or delete on staff_attendance
  for each row execute function tg_staff_attendance_keep();

-- The sign-in screen: everyone on the list, whether they are in, and today's lines.
create or replace function staff_list_today(p_pin text)
returns table (staff_id uuid, name text, code text, open_entry_id bigint, open_since timestamptz, today jsonb)
language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Europe/Oslo')::date;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
  select s.id, s.name, s.staff_list_code, o.id, o.started_at,
         coalesce((select jsonb_agg(jsonb_build_object('start', a.started_at, 'end', a.ended_at) order by a.started_at)
                     from staff_attendance a
                    where a.staff_id = s.id and a.voided_at is null
                      and (a.started_at at time zone 'Europe/Oslo')::date = v_today), '[]'::jsonb)
    from staff s
    left join staff_attendance o on o.staff_id = s.id and o.ended_at is null and o.voided_at is null
   where s.on_staff_list
   order by s.sort_order, s.name;
end; $$;
grant execute on function staff_list_today(text) to anon;

create or replace function staff_list_start(p_pin text, p_staff_id uuid)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare v_open timestamptz; v_now timestamptz := now();
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if not exists (select 1 from staff where id = p_staff_id and on_staff_list) then
    raise exception 'This person is not on the staff list';
  end if;
  select started_at into v_open from staff_attendance
   where staff_id = p_staff_id and ended_at is null and voided_at is null;
  if v_open is not null then
    if (v_open at time zone 'Europe/Oslo')::date = (v_now at time zone 'Europe/Oslo')::date then
      raise exception 'Already signed in since %', to_char(v_open at time zone 'Europe/Oslo', 'HH24:MI');
    end if;
    raise exception 'First say when you finished on %', to_char(v_open at time zone 'Europe/Oslo', 'DD.MM');
  end if;
  insert into staff_attendance (staff_id, started_at) values (p_staff_id, v_now);
  return v_now;
end; $$;
grant execute on function staff_list_start(text, uuid) to anon;

-- p_end_time null means "now". A time is for the day they forgot to sign out:
-- it is saved as entered afterwards, with the time it was entered.
create or replace function staff_list_finish(p_pin text, p_staff_id uuid, p_end_time time default null)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare v_row staff_attendance; v_end timestamptz;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  select * into v_row from staff_attendance
   where staff_id = p_staff_id and ended_at is null and voided_at is null;
  if v_row.id is null then raise exception 'Not signed in'; end if;
  if p_end_time is null then
    v_end := now();
  else
    v_end := (((v_row.started_at at time zone 'Europe/Oslo')::date + p_end_time) at time zone 'Europe/Oslo');
    if v_end <= v_row.started_at then raise exception 'The finish time must be after the start (%)', to_char(v_row.started_at at time zone 'Europe/Oslo', 'HH24:MI'); end if;
    if v_end > now() then raise exception 'The finish time cannot be in the future'; end if;
  end if;
  update staff_attendance
     set ended_at = v_end,
         end_note = case when p_end_time is null then null else 'Finish time entered afterwards' end
   where id = v_row.id;
  return v_end;
end; $$;
grant execute on function staff_list_finish(text, uuid, time) to anon;

-- The list itself, for a period: what an inspector is shown, and what is printed.
create or replace function staff_list_report(p_pin text, p_from date, p_to date)
returns table (id bigint, work_date date, name text, code text,
               started_at timestamptz, ended_at timestamptz,
               start_recorded_at timestamptz, end_recorded_at timestamptz,
               start_note text, end_note text, voided_at timestamptz, void_reason text)
language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
  select a.id, (a.started_at at time zone 'Europe/Oslo')::date, s.name, s.staff_list_code,
         a.started_at, a.ended_at, a.start_recorded_at, a.end_recorded_at,
         a.start_note, a.end_note, a.voided_at, a.void_reason
    from staff_attendance a join staff s on s.id = a.staff_id
   where (a.started_at at time zone 'Europe/Oslo')::date between p_from and p_to
   order by a.started_at, s.sort_order;
end; $$;
grant execute on function staff_list_report(text, date, date) to anon;

-- Owner: a shift nobody signed for (with the reason), saved as entered afterwards.
create or replace function admin_staff_list_add(p_pin text, p_staff_id uuid, p_date date, p_start time, p_end time, p_note text)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_start timestamptz; v_end timestamptz; v_id bigint;
begin
  if not is_owner_pin(p_pin) then raise exception 'Invalid owner PIN'; end if;
  if coalesce(trim(p_note), '') = '' then raise exception 'Say why it is added afterwards'; end if;
  if not exists (select 1 from staff where id = p_staff_id and on_staff_list) then
    raise exception 'This person is not on the staff list';
  end if;
  v_start := (p_date + p_start) at time zone 'Europe/Oslo';
  v_end := (p_date + p_end) at time zone 'Europe/Oslo';
  if v_end <= v_start then raise exception 'The finish must be after the start'; end if;
  if v_end > now() then raise exception 'Only times that have passed can be added'; end if;
  insert into staff_attendance (staff_id, started_at, ended_at, end_recorded_at, start_note, end_note)
  values (p_staff_id, v_start, v_end, now(), 'Added afterwards: ' || trim(p_note), 'Added afterwards')
  returning staff_attendance.id into v_id;
  return v_id;
end; $$;
grant execute on function admin_staff_list_add(text, uuid, date, time, time, text) to anon;

-- Owner: strike out a wrong line. It stays on the list, struck through, with the reason.
create or replace function admin_staff_list_void(p_pin text, p_entry_id bigint, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_owner_pin(p_pin) then raise exception 'Invalid owner PIN'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Say why it is struck out'; end if;
  update staff_attendance set voided_at = now(), void_reason = trim(p_reason)
   where id = p_entry_id and voided_at is null;
  if not found then raise exception 'That line is already struck out'; end if;
end; $$;
grant execute on function admin_staff_list_void(text, bigint, text) to anon;

-- Owner: who is on the list, and their code.
create or replace function admin_staff_list_people(p_pin text, p_staff_id uuid, p_on boolean, p_code text)
returns void language plpgsql security definer set search_path = public as $$
declare v_code text := upper(nullif(trim(coalesce(p_code, '')), ''));
begin
  if not is_owner_pin(p_pin) then raise exception 'Invalid owner PIN'; end if;
  if p_on and v_code is null then raise exception 'Give a code (for example S03)'; end if;
  if v_code is not null and exists (select 1 from staff where staff_list_code = v_code and id <> p_staff_id) then
    raise exception 'Code % is already used', v_code;
  end if;
  update staff set on_staff_list = p_on, staff_list_code = coalesce(v_code, staff_list_code) where id = p_staff_id;
end; $$;
grant execute on function admin_staff_list_people(text, uuid, boolean, text) to anon;

update staff set on_staff_list = true, staff_list_code = 'S01' where name = 'Hassan K.' and staff_list_code is null;
update staff set on_staff_list = true, staff_list_code = 'S02' where name = 'Hadi Z.' and staff_list_code is null;


commit;

-- ── 7. YOUR PRIVATE TEST LINK ──
-- Keep it to yourself: anyone with it can make test bookings (never real ones).
select 'https://studio-serena.vercel.app/book.html?test=' || value as your_private_test_link
  from app_settings where key = 'test_pass';
