-- 0076 - The reminder email gets the "View or cancel" button.
--
-- Asked for on 3 December 2026. Since 0069 the private link to view or
-- cancel an appointment went into the confirmation, the extensions
-- confirmation and the "your appointment has moved" email, but not the
-- reminder the day before - the email a client is most likely to act on.
-- The email itself already shows the button whenever there is a link
-- (messages.ts), so this only has to issue one.
--
-- 1. enqueue_message issues a link for 'reminder' too. Each link is its own
--    token (issue_booking_link), so this does not cancel the link in the
--    confirmation.
-- 2. Reminders already waiting in the queue get a link added, so they carry
--    the button as well.
--
-- Run it whole in the Supabase SQL editor. Safe to run twice.

begin;

create or replace function enqueue_message(p_booking_id uuid, p_key text,
  p_send_after timestamptz default now(), p_extra jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_b bookings; v_link jsonb := '{}'::jsonb;
begin
  select * into v_b from bookings where id = p_booking_id;
  if v_b.id is null then return; end if;

  if p_key in ('booking_confirmed', 'request_approved', 'rescheduled', 'reminder')
     and coalesce(trim(v_b.customer_email), '') <> '' then
    v_link := jsonb_build_object('manageUrl', issue_booking_link(p_booking_id));
  end if;

  -- No address, nothing to send to. Recorded as cancelled rather than left
  -- pending forever, so the queue does not silently fill with the unsendable.
  insert into message_outbox (booking_id, message_key, lang, email, phone, sms_consent,
                              context, send_after, status)
  values (
    p_booking_id, p_key, 'no',
    nullif(trim(coalesce(v_b.customer_email, '')), ''),
    nullif(trim(coalesce(v_b.customer_phone, '')), ''),
    coalesce(v_b.sms_consent, false),
    booking_message_context(p_booking_id) || v_link || coalesce(p_extra, '{}'::jsonb),
    p_send_after,
    case when coalesce(v_b.customer_email, '') = '' and coalesce(v_b.customer_phone, '') = ''
         then 'cancelled' else 'pending' end
  )
  on conflict do nothing;
end; $$;

update message_outbox o
   set context = o.context || jsonb_build_object('manageUrl', issue_booking_link(o.booking_id))
 where o.message_key = 'reminder'
   and o.status = 'pending'
   and o.booking_id is not null
   and coalesce(trim(o.email), '') <> ''
   and not (o.context ? 'manageUrl');

commit;

-- Should print: true, 0
select position('''reminder''' in pg_get_functiondef('public.enqueue_message(uuid, text, timestamptz, jsonb)'::regprocedure)) > 0
         as reminder_gets_link,
       (select count(*) from message_outbox
         where message_key = 'reminder' and status = 'pending' and booking_id is not null
           and coalesce(trim(email), '') <> '' and not (context ? 'manageUrl')) as reminders_without_link;
