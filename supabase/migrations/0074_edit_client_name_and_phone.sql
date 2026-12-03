-- 0074 - Edit appointment: change the client's name or phone number.
--
-- Asked for on 3 December 2026. The panel's Edit appointment screen could
-- change the service and the notes, but a misspelt name or a wrong number
-- could not be put right at all.
--
-- One new function, staff_update_booking_contact, open to anyone with the
-- team PIN (the same as the rest of Edit appointment). What is already there
-- does the rest:
--   - tg_contact_check refuses a number that is not a real mobile number,
--     with a plain sentence the panel shows as it is.
--   - tg_booking_changes writes "Name: old -> new" / "Phone number changed"
--     into the appointment's history.
--   - tg_booking_hano_watch marks an appointment already copied into Hano as
--     changed, so whoever copied it knows to fix it there too.
-- The emails greet the client by customer_first_name, so that is kept in
-- step with the new name: unchanged when only the surname was fixed,
-- otherwise the first word of the new name.
--
-- Run it whole in the Supabase SQL editor. Safe to run twice.

begin;

create or replace function staff_update_booking_contact(
  p_pin text, p_booking_id uuid, p_name text, p_phone text default null)
returns bookings
language plpgsql security definer set search_path = public as $$
declare
  v_b bookings;
  v_name text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
  v_phone text := trim(coalesce(p_phone, ''));
  v_first text;
  v_last text;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;

  select * into v_b from bookings where id = p_booking_id;
  if v_b.id is null then raise exception 'Booking not found'; end if;
  if v_b.status in ('cancelled', 'completed') then
    raise exception 'That appointment is already cancelled or completed';
  end if;

  if v_name = '' then raise exception 'Write the client''s name'; end if;
  if length(v_name) > 100 then raise exception 'That name is too long'; end if;
  -- An empty box leaves the number as it was only if there never was one.
  if p_phone is null then v_phone := v_b.customer_phone; end if;
  if v_phone = '' and coalesce(v_b.customer_phone, '') <> '' then
    raise exception 'Write the client''s phone number';
  end if;

  if v_name = v_b.customer_name then
    v_first := v_b.customer_first_name;
    v_last := v_b.customer_last_name;
  elsif v_b.customer_first_name is not null
        and (v_name = v_b.customer_first_name
             or left(v_name, length(v_b.customer_first_name) + 1) = v_b.customer_first_name || ' ') then
    v_first := v_b.customer_first_name;
    v_last := nullif(trim(substr(v_name, length(v_b.customer_first_name) + 1)), '');
  else
    v_first := split_part(v_name, ' ', 1);
    v_last := nullif(trim(substr(v_name, length(v_first) + 1)), '');
  end if;

  update bookings set
    customer_name = v_name,
    customer_first_name = v_first,
    customer_last_name = v_last,
    customer_phone = v_phone
  where id = p_booking_id
  returning * into v_b;

  return v_b;
end; $$;

revoke all on function staff_update_booking_contact(text, uuid, text, text) from public;
grant execute on function staff_update_booking_contact(text, uuid, text, text) to anon, authenticated;

commit;

-- Should print: true, true
select has_function_privilege('anon', 'public.staff_update_booking_contact(text, uuid, text, text)', 'execute') as panel_can_call,
       (select prosecdef from pg_proc where oid = 'public.staff_update_booking_contact(text, uuid, text, text)'::regprocedure) as runs_as_owner;
