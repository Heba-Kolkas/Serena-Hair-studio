-- 0080 - "Email a reminder" in the appointment details (4 December 2026).
--
-- The reminder still goes by itself the day before at 10:00. This adds a
-- button so the salon can send one more whenever it wants - a client who
-- booked weeks ahead, one who asked to be reminded again. It is the same email
-- as the automatic one, in the language she booked in, with her own "View or
-- cancel" link.
--
--   1. staff_reminder_email(pin, booking) checks the appointment can have one
--      (confirmed, not started yet, has an email address), issues her private
--      link and returns what the email needs. The panel then sends it through
--      send-message straight away, so it can say "sent" or why not.
--   2. Each one sent by hand is recorded as 'reminder_manual'. The ledger lets
--      a booking have each kind of message once; a reminder sent by hand may
--      be sent again, so it is left out of that rule.
--
-- Safe to run again. The check at the bottom should show two "true".

-- ═══ 1. WHAT THE EMAIL NEEDS ═══
create or replace function staff_reminder_email(p_pin text, p_booking_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_b bookings;
  v_last timestamptz;
begin
  if not verify_staff_pin(p_pin) then raise exception 'Invalid PIN'; end if;
  select * into v_b from bookings where id = p_booking_id;
  if v_b.id is null then raise exception 'This appointment was not found'; end if;
  if v_b.status <> 'confirmed' then
    raise exception 'Only a confirmed appointment can get a reminder';
  end if;
  if (v_b.date + v_b.start_time) <= (now() at time zone 'Europe/Oslo') then
    raise exception 'This appointment has already started';
  end if;
  if coalesce(trim(v_b.customer_email), '') = '' then
    raise exception 'There is no email address on this booking';
  end if;

  select max(created_at) into v_last
    from sent_messages
   where booking_id = p_booking_id and channel = 'email' and status = 'sent'
     and message_key in ('reminder', 'reminder_manual');
  -- A second tap, not a second reminder.
  if v_last > now() - interval '1 minute' then
    raise exception 'A reminder was emailed to this client a moment ago';
  end if;

  return jsonb_build_object(
    'email', trim(v_b.customer_email),
    'lang', coalesce(v_b.lang, 'no'),
    'last_sent', v_last,
    'context', booking_message_context(p_booking_id)
               || jsonb_build_object('manageUrl', issue_booking_link(p_booking_id))
  );
end; $$;

revoke all on function staff_reminder_email(text, uuid) from public, authenticated;
grant execute on function staff_reminder_email(text, uuid) to anon;

-- ═══ 2. A REMINDER BY HAND MAY GO MORE THAN ONCE ═══
create unique index if not exists sent_messages_once_v2
  on sent_messages (booking_id, message_key, channel)
  where booking_id is not null and status = 'sent' and message_key <> 'reminder_manual';
drop index if exists sent_messages_once;
alter index sent_messages_once_v2 rename to sent_messages_once;

-- ═══ CHECK ═══
select
  exists (select 1 from pg_proc where proname = 'staff_reminder_email')            as reminder_button_ready,
  (select indexdef like '%reminder_manual%' from pg_indexes
    where indexname = 'sent_messages_once')                                        as reminders_by_hand_recorded;
