-- 0081 - The red "!" for cancellation fees only when one is really waiting
-- (4 December 2026).
--
-- The menu showed a red "!" with no reason anyone could see. It came from a
-- test booking cancelled late, which asked for a fee decision like a real one.
-- And once a fee was marked "Charged in Hano" it left the list but stayed in
-- the count, so the "!" never went away.
--
--   1. The count asks the same question as the list: not decided yet - not let
--      go, not invoiced, not charged in Hano.
--   2. Test bookings are left out of both. A test never costs anyone money.
--
-- Safe to run again. The check at the bottom should show two "true".

-- ═══ 1. THE COUNT BEHIND THE "!" ═══
create or replace function staff_fee_decisions_count(p_pin text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  select count(*)::int into v_n
  from bookings b
  left join invoices i on i.booking_id = b.id and i.status in ('unpaid', 'paid')
  where (b.late_cancellation or b.status = 'no_show')
    and not coalesce(b.is_test, false)
    and not coalesce(b.cancellation_fee_waived, false)
    and not coalesce(b.cancellation_fee_settled, false)
    and i.id is null;
  return coalesce(v_n, 0);
end; $$;

-- ═══ 2. THE LIST - the same as before, without test bookings ═══
create or replace function staff_fee_decisions(p_pin text, p_view text default 'pending')
returns table (
  booking_id uuid, customer_name text, customer_phone text, customer_email text, sms_consent boolean,
  service_name text, staff_name text, appointment_date date, start_time time, reason text,
  hours_notice numeric, cancellation_fee numeric, fee_is_estimate boolean, expected_total numeric,
  fee_waived boolean, invoice_id uuid, invoice_status text, invoice_amount numeric,
  invoice_sent_at timestamptz, cancelled_at timestamptz, fee_settled boolean, fee_settled_at timestamptz
)
language plpgsql security definer set search_path = public as $$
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
    and not coalesce(b.is_test, false)
    and case
          when p_view = 'history' then
            (coalesce(b.cancellation_fee_waived, false) or i.id is not null or coalesce(b.cancellation_fee_settled, false))
          else
            (not coalesce(b.cancellation_fee_waived, false) and i.id is null and not coalesce(b.cancellation_fee_settled, false))
        end
  order by b.date desc, b.start_time desc;
end; $$;

-- ═══ CHECK ═══
select
  (select prosrc like '%cancellation_fee_settled%' and prosrc like '%is_test%'
     from pg_proc where proname = 'staff_fee_decisions_count')                     as fee_count_fixed,
  (select prosrc like '%is_test%' from pg_proc where proname = 'staff_fee_decisions') as fee_list_skips_tests;
