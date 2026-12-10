-- 0104 - The waiting list shows whether the person already has an appointment
-- (10 December 2026, the salon: "add a note in the waiting list to know if the
-- person already has an appointment or not").
--
--   * Each person on the waiting list now comes with their next appointment
--     (day, time, service, stylist) and how many upcoming appointments they
--     have. "Upcoming" means booked or waiting to be confirmed, not cancelled,
--     and not yet started.
--   * The person is matched on phone number or email, so it works whether
--     they booked online or the salon put them in.
--   * The panel shows "Already booked: Thu 11 Dec, 15:00 - ... with ..." or
--     "No appointment booked".
--
-- Safe to run more than once. Creates no tables. The check at the bottom
-- should show two "true".

drop function if exists staff_waitlist(text);

create function staff_waitlist(p_pin text)
returns table (
  id uuid, customer_name text, customer_phone text, customer_email text,
  service_id uuid, service_name text, staff_id uuid, staff_name text,
  earliest_date date, latest_date date, notes text, lang text, created_at timestamptz,
  added_by_staff boolean, offers int, last_offer_at timestamptz,
  appt_count int, next_appt_date date, next_appt_start time, next_appt_service text, next_appt_staff text
) language plpgsql security definer set search_path = public as $$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
    select w.id, w.customer_name, w.customer_phone, w.customer_email,
           w.service_id, s.name, w.staff_id, st.name,
           w.earliest_date, w.latest_date, w.notes, w.lang, w.created_at, w.added_by_staff,
           (select count(*)::int from waitlist_offers o where o.entry_id = w.id),
           (select max(o.sent_at) from waitlist_offers o where o.entry_id = w.id),
           coalesce(nb.n, 0), nb.d, nb.t, nb.svc, nb.stf
      from waitlist_entries w
      join services s on s.id = w.service_id
      left join staff st on st.id = w.staff_id
      -- 0104: their next appointment, matched on phone or email.
      left join lateral (
        select b.date as d, b.start_time as t, sb.name as svc, stb.name as stf,
               count(*) over ()::int as n
          from bookings b
          join services sb on sb.id = b.service_id
          left join staff stb on stb.id = b.staff_id
         where b.status in ('pending', 'confirmed')
           and (b.status <> 'pending' or b.hold_expires_at is null or b.hold_expires_at > now())
           and (b.date + b.start_time) at time zone 'Europe/Oslo' > now()
           and ((length(coalesce(phone_key(w.customer_phone), '')) >= 8
                 and phone_key(b.customer_phone) = phone_key(w.customer_phone))
                or (coalesce(trim(w.customer_email), '') <> ''
                    and lower(trim(b.customer_email)) = lower(trim(w.customer_email))))
         order by b.date, b.start_time
         limit 1
      ) nb on true
     where w.active
       and (w.latest_date is null or w.latest_date >= (now() at time zone 'Europe/Oslo')::date)
     order by w.created_at;
end; $$;

revoke all on function staff_waitlist(text) from public, authenticated;
grant execute on function staff_waitlist(text) to anon, service_role;

-- ═══ CHECK ═══
select
  pg_get_function_result('staff_waitlist(text)'::regprocedure) like '%appt_count integer, next_appt_date date%' as shows_next_appointment,
  has_function_privilege('anon', 'staff_waitlist(text)', 'execute')
    and not has_function_privilege('authenticated', 'staff_waitlist(text)', 'execute')                        as panel_can_read_it;
