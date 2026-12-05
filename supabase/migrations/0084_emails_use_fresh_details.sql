-- 0084 - Emails show the appointment as it is when they go out
-- (5 December 2026).
--
-- A queued email kept the details from the moment it was queued. Two ways
-- that went wrong:
--   1. Add-ons never showed. The booking is saved, its emails are queued,
--      and only then are its add-ons attached - so the confirmation and the
--      reminder said "Toner" for a toner with a haircut.
--   2. The reminder now waits until 26 hours before. Change the service or
--      the client's name in between, and it still showed the old one.
--
-- Now every email for an appointment picks up the appointment's details
-- (service, add-ons, stylist, time, name, cancellation terms) just before it
-- goes. The private "View or cancel" link, and anything added for that one
-- email, stay as they were. Waitlist and "my appointments" emails are not
-- tied to one appointment and are left alone.
--
-- Also: the four functions that run the email queue were still open to
-- signed-in accounts (see 0082). Only the server uses them, with its own key.
--
-- Safe to run again. The check at the bottom should show three "true".

-- ═══ 1. FRESH DETAILS AT SENDING TIME ═══
create or replace function claim_due_messages(p_limit integer default 20)
returns setof message_outbox
language plpgsql security definer set search_path = public as $$
begin
  return query
  with due as (
    select o.id from message_outbox o
    where o.status = 'pending'
      and o.send_after <= now()
      -- Five tries, then it stops and waits to be looked at. A message that
      -- can never send must not be retried until the end of time.
      and o.attempts < 5
    order by o.send_after
    limit p_limit
    for update skip locked
  )
  update message_outbox m
     set status = 'sending',
         attempts = m.attempts + 1,
         context = case
           when m.booking_id is null then m.context
           else m.context || coalesce(booking_message_context(m.booking_id) - 'manageUrl', '{}'::jsonb)
         end
    from due
   where m.id = due.id
  returning m.*;
end; $$;

-- ═══ 2. THE QUEUE IS FOR THE SERVER ONLY ═══
revoke execute on function claim_due_messages(integer)            from public, anon, authenticated;
revoke execute on function defer_message(bigint, timestamptz)     from public, anon, authenticated;
revoke execute on function mark_message_failed(bigint, text)      from public, anon, authenticated;
revoke execute on function mark_message_sent(bigint)              from public, anon, authenticated;
grant  execute on function claim_due_messages(integer)            to service_role;
grant  execute on function defer_message(bigint, timestamptz)     to service_role;
grant  execute on function mark_message_failed(bigint, text)      to service_role;
grant  execute on function mark_message_sent(bigint)              to service_role;

-- ═══ CHECK ═══
select
  (select prosrc like '%booking_message_context%' from pg_proc where proname = 'claim_due_messages') as emails_use_fresh_details,
  not (has_function_privilege('authenticated', 'claim_due_messages(integer)', 'execute')
    or has_function_privilege('authenticated', 'defer_message(bigint, timestamptz)', 'execute')
    or has_function_privilege('authenticated', 'mark_message_failed(bigint, text)', 'execute')
    or has_function_privilege('authenticated', 'mark_message_sent(bigint)', 'execute'))           as queue_closed_to_accounts,
  (has_function_privilege('service_role', 'claim_due_messages(integer)', 'execute')
    and has_function_privilege('service_role', 'mark_message_sent(bigint)', 'execute'))            as server_still_sends;
