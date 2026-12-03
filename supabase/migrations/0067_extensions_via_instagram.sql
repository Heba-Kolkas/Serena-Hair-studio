-- 0067 - Extensions are arranged over Instagram; the panel keeps a small order list.
--
-- Decided 3 December 2026: every extensions client starts with a conversation
-- (consultation, colour, deposit, ordering the hair), so that conversation
-- happens on Instagram and the salon puts the fitting in the diary itself
-- with New booking. Payments stay in Hano, as for everything else.
--
-- 1. Online booking refuses extensions - the service and the add-on on a
--    colour - with a message pointing to Instagram. Extensions no longer need
--    "confirming", so a fitting the salon books by hand is confirmed at once
--    (until now it came out as a request waiting two days for an answer).
-- 2. The order list in the panel: an Instagram field, and Done / Cancel so an
--    order leaves the list once it is finished. Search covers name, phone and
--    Instagram.
-- 3. Taken out, because nothing uses them any more: the online order lookup,
--    "allow booking before the deposit", the "told the client" step, the
--    "fitting soon, hair not here" warning, and the Requests screen with its
--    accept / decline. No service needs confirming after this, so nothing can
--    become a request. There were no orders and no requests when this was
--    written, so no data is lost.
-- 4. "Forget a client" and the automatic 5-year clean-up now clear extension
--    orders too. Until now they skipped them.
--
-- Run it whole in the Supabase SQL editor.

begin;

-- 1. Online booking: extensions go to Instagram
update services set requires_confirmation = false where category = 'Hair Extensions';
update addons set requires_confirmation = false where exclusive_group = 'extensions';

create or replace function extensions_booking_block(p_phone text, p_service_id uuid, p_addon_ids uuid[], p_date date)
returns text language plpgsql stable security definer set search_path = public as $$
begin
  if not is_extensions_booking(p_service_id, p_addon_ids) then return null; end if;
  return 'Extensions are booked through Instagram. Message us at @studioserena.hair and we will set up your consultation and fitting with you.';
end; $$;

-- 3. Parts nothing uses any more (dropped before the columns they read)
drop function if exists extensions_status_for(text, text);
drop function if exists staff_set_booking_before_deposit(text, uuid, boolean);
drop function if exists staff_mark_extensions_notified(text, uuid);
drop function if exists staff_extension_orders_at_risk(text, integer);
drop function if exists staff_extension_history(text, text);
drop function if exists staff_list_extension_orders(text, text);
drop function if exists staff_add_extension_order(text, text, text, text, uuid, text, text, text, text, numeric, numeric, boolean, text, uuid);
drop function if exists admin_get_pending_bookings(text);
drop function if exists admin_get_request_history(text, integer);
drop function if exists admin_decide_booking(text, uuid, text, text);
drop function if exists staff_pending_count(text);

-- 2. The order list
alter table extension_orders add column if not exists customer_instagram text;
alter table extension_orders add column if not exists finished_at timestamptz;
alter table extension_orders drop column if exists booking_allowed_before_deposit;
alter table extension_orders drop column if exists notified_at;

update extension_orders set status = 'arrived' where status = 'notified';
alter table extension_orders drop constraint if exists extension_orders_status_check;
alter table extension_orders add constraint extension_orders_status_check
  check (status in ('ordered', 'arrived', 'fitted', 'cancelled'));

create function staff_add_extension_order(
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
grant execute on function staff_add_extension_order(text, text, text, text, text, uuid, text, text, text, text, numeric, numeric, boolean, text) to anon;

-- Open orders plus those finished in the last 30 days; with a search, every
-- order whose name, phone or Instagram matches, however old.
create function staff_list_extension_orders(p_pin text, p_query text default null)
returns table(
  id uuid, customer_name text, customer_phone text, customer_email text, customer_instagram text,
  staff_name text, colour text, length_cm text, quantity text, supplier text, notes text,
  total_agreed numeric, deposit_amount numeric, deposit_paid boolean, balance_due numeric,
  status text, ordered_at timestamptz, arrived_at timestamptz, finished_at timestamptz,
  days_waiting integer)
language plpgsql security definer set search_path = public as $$
declare
  v_q text := trim(coalesce(p_query, ''));
  v_digits text := regexp_replace(trim(coalesce(p_query, '')), '\D', '', 'g');
  v_ig text := coalesce(instagram_handle(p_query), '');
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
  select o.id, o.customer_name, o.customer_phone, o.customer_email, o.customer_instagram,
         st.name, o.colour, o.length_cm, o.quantity, o.supplier, o.notes,
         o.total_agreed, o.deposit_amount, o.deposit_paid,
         case when o.total_agreed is null then null
              else o.total_agreed - coalesce(o.deposit_amount, 0) end,
         o.status, o.ordered_at, o.arrived_at, o.finished_at,
         ((now() at time zone 'Europe/Oslo')::date - (o.ordered_at at time zone 'Europe/Oslo')::date)::int
    from extension_orders o
    left join staff st on st.id = o.staff_id
   where case when v_q = '' then
           o.status in ('ordered', 'arrived') or o.finished_at > now() - interval '30 days'
         else
           o.customer_name ilike '%' || v_q || '%'
           or (length(v_digits) >= 3
               and regexp_replace(o.customer_phone, '\D', '', 'g') like '%' || v_digits || '%')
           or (v_ig <> '' and coalesce(o.customer_instagram, '') like '%' || v_ig || '%')
         end
   order by case o.status when 'arrived' then 0 when 'ordered' then 1 else 2 end,
            o.finished_at desc nulls last,
            o.ordered_at;
end; $$;
grant execute on function staff_list_extension_orders(text, text) to anon;

-- Done (fitted) once the hair is in; Cancel at any point before that.
create function staff_finish_extension_order(p_pin text, p_order_id uuid, p_outcome text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  if p_outcome not in ('fitted', 'cancelled') then raise exception 'Unknown outcome'; end if;
  update extension_orders set status = p_outcome, finished_at = now()
   where extension_orders.id = p_order_id
     and (status = 'arrived' or (status = 'ordered' and p_outcome = 'cancelled'));
  if not found then raise exception 'That order has already been finished or cancelled'; end if;
end; $$;
grant execute on function staff_finish_extension_order(text, uuid, text) to anon;

-- 4. Erasure and the 5-year clean-up reach extension orders too
create or replace function admin_forget_client(p_pin text, p_email text)
returns integer language plpgsql security definer set search_path = public as $$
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
  update extension_orders set
    customer_name = 'Slettet', customer_phone = '', customer_email = null,
    customer_instagram = null, notes = null
   where lower(coalesce(customer_email, '')) = v_email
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

create or replace function purge_old_customer_data()
returns integer language plpgsql security definer set search_path = public as $$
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
  update extension_orders set
    customer_name = 'Slettet', customer_phone = '', customer_email = null,
    customer_instagram = null, notes = null
   where (ordered_at at time zone 'Europe/Oslo')::date < v_cutoff and customer_name <> 'Slettet';
  if v_count > 0 then
    insert into activity_log (action, detail)
    values ('client_data_deleted', format('5-year clean-up: %s appointments anonymised', v_count));
  end if;
  return v_count;
end; $$;

commit;

-- Should print: true, true, true, 0, 0
select
  extensions_booking_block(null, (select id from services where category = 'Hair Extensions' limit 1), null, current_date) is not null as online_extensions_refused,
  to_regprocedure('public.staff_finish_extension_order(text, uuid, text)') is not null as done_cancel_ready,
  exists (select 1 from information_schema.columns where table_schema = 'public'
            and table_name = 'extension_orders' and column_name = 'customer_instagram') as instagram_field_ready,
  (select count(*) from services where category = 'Hair Extensions' and requires_confirmation)
    + (select count(*) from addons where exclusive_group = 'extensions' and requires_confirmation) as still_needing_confirmation,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('extensions_status_for', 'admin_get_pending_bookings',
      'admin_decide_booking', 'staff_pending_count', 'staff_mark_extensions_notified')) as old_parts_left;
