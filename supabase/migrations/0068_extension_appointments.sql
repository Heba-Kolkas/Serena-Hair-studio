-- 0068 - Book the client's appointment from her order, and see it beside her name.
--
-- Asked for on 3 December 2026, the same day as 0067. Extensions go:
-- consultation, then the order, then her appointment in the diary.
-- 1. Saving a new order goes straight on to booking the appointment, and an
--    order with none has a Book appointment button. That booking is tied to
--    the order (extension_orders.booking_id, which was already there).
-- 2. The order list shows each client's appointment next to her name: day,
--    time and stylist, or that none is booked yet. It finds the appointment
--    through that tie or, for one put in the diary some other way, as her
--    first extensions appointment on the same phone number from the order
--    date on. Cancelled appointments and no-shows don't count.
-- 3. Once that appointment is over, the order counts as done by itself and
--    moves to Finished; nobody has to press Done. This is worked out each time
--    the list is read rather than saved, so if the appointment is marked a
--    no-show or cancelled afterwards, the order comes back on the list.
-- 4. The message for anyone trying to book extensions online no longer talks
--    about a "fitting", which the salon does not call it.
--
-- Run it whole in the Supabase SQL editor.

begin;

-- 1. Tie an appointment to its order
create or replace function staff_link_extension_booking(p_pin text, p_order_id uuid, p_booking_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  update extension_orders set booking_id = p_booking_id
   where extension_orders.id = p_order_id and status in ('ordered', 'arrived');
  if not found then raise exception 'That order has already been finished or cancelled'; end if;
end; $$;
grant execute on function staff_link_extension_booking(text, uuid, uuid) to anon;

-- 2 and 3. The list, with each order's appointment
drop function if exists staff_list_extension_orders(text, text);
create function staff_list_extension_orders(p_pin text, p_query text default null)
returns table(
  id uuid, customer_name text, customer_phone text, customer_email text, customer_instagram text,
  staff_id uuid, staff_name text, colour text, length_cm text, quantity text, supplier text, notes text,
  total_agreed numeric, deposit_amount numeric, deposit_paid boolean, balance_due numeric,
  status text, ordered_at timestamptz, arrived_at timestamptz, finished_at timestamptz,
  days_waiting integer,
  appt_id uuid, appt_date date, appt_time time, appt_staff text, done_by_appt boolean)
language plpgsql security definer set search_path = public as $$
declare
  v_q text := trim(coalesce(p_query, ''));
  v_digits text := regexp_replace(trim(coalesce(p_query, '')), '\D', '', 'g');
  v_ig text := coalesce(instagram_handle(p_query), '');
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
  with withappt as (
    select x.*,
           ab.id as a_id, ab.date as a_date, ab.start_time as a_time, ab.staff_id as a_staff,
           coalesce(ab.id is not null
                    and (ab.date + ab.end_time) at time zone 'Europe/Oslo' <= now(), false) as a_over,
           (ab.date + ab.end_time) at time zone 'Europe/Oslo' as a_end_at
      from extension_orders x
      left join lateral (
        select b.id, b.date, b.start_time, b.end_time, b.staff_id
          from bookings b
         where x.status in ('ordered', 'arrived')
           and b.status not in ('cancelled', 'no_show')
           and (b.id = x.booking_id
                or (not coalesce(b.is_test, false)
                    and phone_key(x.customer_phone) <> ''
                    and phone_key(b.customer_phone) = phone_key(x.customer_phone)
                    and b.date >= (x.ordered_at at time zone 'Europe/Oslo')::date
                    and b.service_id in (select s.id from services s where s.category = 'Hair Extensions')))
         order by (b.id = x.booking_id) desc nulls last, b.date, b.start_time
         limit 1
      ) ab on true
  ), e as (
    select w.*,
           case when w.a_over then 'fitted' else w.status end as e_status,
           case when w.a_over then w.a_end_at else w.finished_at end as e_finished
      from withappt w
  )
  select e.id, e.customer_name, e.customer_phone, e.customer_email, e.customer_instagram,
         e.staff_id, st.name, e.colour, e.length_cm, e.quantity, e.supplier, e.notes,
         e.total_agreed, e.deposit_amount, e.deposit_paid,
         case when e.total_agreed is null then null
              else e.total_agreed - coalesce(e.deposit_amount, 0) end,
         e.e_status, e.ordered_at, e.arrived_at, e.e_finished,
         ((now() at time zone 'Europe/Oslo')::date - (e.ordered_at at time zone 'Europe/Oslo')::date)::int,
         e.a_id, e.a_date, e.a_time, ast.name, e.a_over
    from e
    left join staff st on st.id = e.staff_id
    left join staff ast on ast.id = e.a_staff
   where case when v_q = '' then
           e.e_status in ('ordered', 'arrived') or e.e_finished > now() - interval '30 days'
         else
           e.customer_name ilike '%' || v_q || '%'
           or (length(v_digits) >= 3
               and regexp_replace(e.customer_phone, '\D', '', 'g') like '%' || v_digits || '%')
           or (v_ig <> '' and coalesce(e.customer_instagram, '') like '%' || v_ig || '%')
         end
   -- Hair that is here, then hair on order; in each, clients with no
   -- appointment booked first, then by appointment date. Finished last,
   -- newest first.
   order by case e.e_status when 'arrived' then 0 when 'ordered' then 1 else 2 end,
            case when e.e_status in ('ordered', 'arrived') then e.a_id is not null end,
            case when e.e_status in ('ordered', 'arrived') then e.a_date end,
            case when e.e_status in ('ordered', 'arrived') then e.a_time end,
            e.e_finished desc nulls last,
            e.ordered_at;
end; $$;
grant execute on function staff_list_extension_orders(text, text) to anon;

-- 4. No "fitting" in what clients read
create or replace function extensions_booking_block(p_phone text, p_service_id uuid, p_addon_ids uuid[], p_date date)
returns text language plpgsql stable security definer set search_path = public as $$
begin
  if not is_extensions_booking(p_service_id, p_addon_ids) then return null; end if;
  return 'Extensions are booked through Instagram. Message us at @studioserena.hair and we will set up your consultation and book your appointment with you.';
end; $$;

commit;

-- Should print: true, true, true
select
  to_regprocedure('public.staff_link_extension_booking(text, uuid, uuid)') is not null as order_link_ready,
  exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = 'staff_list_extension_orders'
             and pg_get_function_result(p.oid) like '%appt_date%') as list_shows_appointment,
  extensions_booking_block(null, (select id from services where category = 'Hair Extensions' limit 1), null, current_date)
    not like '%fitting%' as no_fitting_wording;
