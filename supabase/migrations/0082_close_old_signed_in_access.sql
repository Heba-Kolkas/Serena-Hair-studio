-- 0082 - Close the old "signed-in account" door (5 December 2026).
--
-- Long ago the admin page signed in with an email and a password, and every
-- table got a rule: "anyone signed in may read and change everything". The
-- site no longer signs anyone in - the panel works with PINs, through
-- functions that check the PIN first - but the rules stayed, and new accounts
-- can still be made with the public key. Anyone who made one and confirmed
-- its email could have read every booking, every client's details and the
-- PINs.
--
-- This removes those rules. Nothing in the site, the panel or the emails
-- uses them:
--   - visitors and the booking page use the public "read" rules, which stay;
--   - the panel and the owner area go through PIN-checked functions;
--   - the email jobs run with the server key, which rules never apply to.
--
-- Also turn off new sign-ups in the dashboard (Authentication -> Sign In /
-- Providers -> "Allow new users to sign up": off). After this file a
-- signed-in account sees no more than a visitor, so that is a second lock.
--
-- Safe to run again. The check at the bottom should show 0 and true.

drop policy if exists "admin read activity_log"              on activity_log;
drop policy if exists "admin manage addons"                  on addons;
drop policy if exists "admin manage app_settings"            on app_settings;
drop policy if exists "admin manage blocked_slots"           on blocked_slots;
drop policy if exists "admin full access to booking_addons"  on booking_addons;
drop policy if exists "admin manage booking_terms"           on booking_terms;
drop policy if exists "admin full access to bookings"        on bookings;
drop policy if exists "admin manage business_hours"          on business_hours;
drop policy if exists "admin manage client_notes"            on client_notes;
drop policy if exists "admin manage extension_orders"        on extension_orders;
drop policy if exists "admin manage gated_clients"           on gated_clients;
drop policy if exists "admin manage invoices"                on invoices;
drop policy if exists "admin manage sent_messages"           on sent_messages;
drop policy if exists "admin manage service_addons"          on service_addons;
drop policy if exists "admin manage services"                on services;
drop policy if exists "admin manage staff"                   on staff;
drop policy if exists "admin manage staff_day_policy"        on staff_day_policy;
drop policy if exists "admin manage staff_hours_override"    on staff_hours_override;
drop policy if exists "admin manage staff_service_schedule"  on staff_service_schedule;
drop policy if exists "admin manage staff_services"          on staff_services;
drop policy if exists "admin manage waitlist"                on waitlist_entries;
drop policy if exists "admin manage waitlist_offers"         on waitlist_offers;

-- ═══ CHECK ═══
-- signed_in_rules_left: 0 = no rule anywhere still opens a table to signed-in accounts.
-- public_reads_kept:    true = the booking page's own read rules are still there.
select
  (select count(*) from pg_policies
     where schemaname = 'public' and coalesce(qual, '') || coalesce(with_check, '') like '%authenticated%') as signed_in_rules_left,
  (select count(*) >= 10 from pg_policies
     where schemaname = 'public' and policyname like 'public read%')                                         as public_reads_kept;
