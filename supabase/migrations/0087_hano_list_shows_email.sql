-- 0087 - The Hano list shows each client's email as well as name and phone
-- (5 December 2026, asked by the salon).
--
-- 1. The panel's Hano list (staff_hano_list) returns the email too.
-- 2. The daily "Hano list" email carries it for every appointment.
-- 3. The "Update Hano" emails (new / moved / changed / cancelled after the
--    list went out) add a "Phone · Email" line, as late cancellations
--    already did.
--
-- Safe to run again. The check at the bottom should show three "true".

-- ═══ 1. PANEL LIST ═══
-- The columns change, so the function has to be dropped and made again.
drop function if exists staff_hano_list(text, date);
create function staff_hano_list(p_pin text, p_date date)
 returns table(id uuid, date date, start_time time without time zone, end_time time without time zone,
               status booking_status, staff_id uuid, staff_name text, customer_name text,
               customer_phone text, customer_email text, service_name text, addons text, notes text,
               booking_ref text, hano_added_at timestamp with time zone,
               hano_changed_at timestamp with time zone, hano_change text,
               created_at timestamp with time zone)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  return query
  select b.id, b.date, b.start_time, b.end_time, b.status,
         st.id, st.name, b.customer_name, b.customer_phone, b.customer_email,
         sv.name, booking_addons_label(b.id), b.notes, b.booking_ref,
         b.hano_added_at, b.hano_changed_at, b.hano_change, b.created_at
    from bookings b
    join staff st on st.id = b.staff_id
    join services sv on sv.id = b.service_id
   where b.date = p_date and not b.is_test
     and (b.status not in ('cancelled', 'pending')
          or (b.status = 'cancelled' and b.hano_added_at is not null))
   order by st.sort_order, b.start_time;
end; $function$;

revoke all on function staff_hano_list(text, date) from public, authenticated;
grant execute on function staff_hano_list(text, date) to anon;

-- ═══ 2 + 3. THE EMAILS ═══
create or replace function public.hano_mail_due()
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_now    timestamp := now() at time zone 'Europe/Oslo';
  v_today  date := (now() at time zone 'Europe/Oslo')::date;
  v_hour   int := coalesce((select value::int from app_settings where key = 'hano_digest_hour'), 16);
  v_dates  date[];
  v_digest jsonb;
  v_alerts jsonb;
begin
  if extract(hour from v_now) >= v_hour then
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
                  'client_email', nullif(trim(b.customer_email), ''),
                  'service', sv.name, 'addons', booking_addons_label(b.id), 'notes', b.notes,
                  'ref', upper(b.booking_ref))
                  order by b.date, st.sort_order, b.start_time), '[]'::jsonb))
        into v_digest
        from bookings b
        join staff st on st.id = b.staff_id
        join services sv on sv.id = b.service_id
       where b.date = any(v_dates) and not b.is_test and b.status not in ('cancelled', 'pending');
      if v_digest is null then
        v_digest := jsonb_build_object('dates', to_jsonb(v_dates), 'rows', '[]'::jsonb);
      end if;
    end if;
  end if;

  -- Late cancellations already carry phone and email in their text.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'kind', a.kind, 'date', a.appointment_date,
           'detail', a.detail
             || case when a.kind <> 'late_cancelled' and b.id is not null
                     then E'\n' || 'Phone: ' || coalesce(nullif(trim(b.customer_phone), ''), '-')
                          || '  ·  Email: ' || coalesce(nullif(trim(b.customer_email), ''), '-')
                     else '' end)
           order by a.created_at), '[]'::jsonb)
    into v_alerts
    from hano_alerts a
    left join bookings b on b.id = a.booking_id
   where a.sent_at is null;

  return jsonb_build_object(
    'email', (select value from app_settings where key = 'hano_email'),
    'site', get_site_url(),
    'digest', v_digest,
    'alerts', v_alerts);
end; $function$;

-- ═══ CHECK ═══
select
  pg_get_function_result('staff_hano_list(text, date)'::regprocedure) like '%customer_email%' as panel_list_has_email,
  has_function_privilege('anon', 'staff_hano_list(text, date)', 'execute')             as panel_can_read_it,
  (select prosrc like '%client_email%' from pg_proc where proname = 'hano_mail_due')   as emails_have_email;
