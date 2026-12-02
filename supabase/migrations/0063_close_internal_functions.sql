-- Close database functions that were never meant to be called from a browser.
--
-- Postgres lets everyone (PUBLIC) run a new function unless told otherwise,
-- and Supabase also grants anon/authenticated. These functions run with the
-- owner's rights (SECURITY DEFINER) and check no PIN or secret, so anyone
-- holding the site's public key could call them directly:
--
--   book_appointment_core      made a booking while online booking was paused
--                              (0058 closed book_appointment, not this), and
--                              could skip the overlap and horizon checks
--   bookings_needing_reminder  listed upcoming clients' names and contact details
--   waitlist_candidates        listed waiting-list names and phone numbers
--   enqueue_message,           queued emails to any booking, whose ids the
--   booking_message_context    reminder list above handed out
--   ...and the internal helpers below.
--
-- Nothing outside the database calls any of them with the public key: every
-- caller is another SECURITY DEFINER function (book_appointment,
-- staff_book_appointment, the booking triggers, join_waitlist, the admin_*
-- and staff_* functions), and those run as the owner, which keeps its rights.
-- service_role keeps its own grant. client_must_call stays open (the booking
-- page uses it) and record_sent_message stays open for now (send-message
-- records manual staff messages with the public key).
--
-- To undo one: grant execute on function <name> to anon;

revoke execute on function book_appointment_core(uuid, uuid, date, time, text, text, text, text, uuid[], boolean, boolean, boolean) from public, anon, authenticated;
revoke execute on function bookings_needing_reminder(text)                from public, anon, authenticated;
revoke execute on function waitlist_candidates                            from public, anon, authenticated;
revoke execute on function waitlist_slot_progress                         from public, anon, authenticated;
revoke execute on function record_waitlist_offer                          from public, anon, authenticated;
revoke execute on function enqueue_message(uuid, text, timestamptz, jsonb) from public, anon, authenticated;
revoke execute on function enqueue_waitlist_message(uuid, text)           from public, anon, authenticated;
revoke execute on function booking_message_context(uuid)                  from public, anon, authenticated;
revoke execute on function booking_addons_label(uuid)                     from public, anon, authenticated;
revoke execute on function purge_old_customer_data()                      from public, anon, authenticated;
revoke execute on function purge_booking_attempts()                       from public, anon, authenticated;
revoke execute on function outbox_health()                                from public, anon, authenticated;
revoke execute on function unsold_gaps(integer)                           from public, anon, authenticated;
revoke execute on function booking_rate_ok(text)                          from public, anon, authenticated;
revoke execute on function extensions_booking_block(text, uuid, uuid[], date) from public, anon, authenticated;
revoke execute on function is_extensions_booking(uuid, uuid[])            from public, anon, authenticated;
revoke execute on function service_is_long(uuid)                          from public, anon, authenticated;
revoke execute on function auth_failure_count(text, interval)             from public, anon, authenticated;
revoke execute on function auth_failure_count_for(text, interval, text)   from public, anon, authenticated;
revoke execute on function throttle_identity(text)                        from public, anon, authenticated;

-- So the next new function starts closed rather than open to everyone.
alter default privileges in schema public revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
