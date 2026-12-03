-- 0072 - Fix: "Email me my link" and the second-appointment check.
--
-- 0069 counts these two requests in auth_failures, so that nobody can try
-- address after address. But that table only accepted the kinds 'pin',
-- 'client_lookup' and 'extensions_lookup', so every request was refused with
-- an error, and My Appointments said "Something went wrong" (found on
-- 3 December 2026, straight after 0069 was run). Nothing was sent and nothing
-- was saved by those failed requests, so there is nothing to clean up.
--
-- Run it whole in the Supabase SQL editor. Safe to run twice.

begin;

alter table auth_failures drop constraint if exists auth_failures_kind_check;
alter table auth_failures add constraint auth_failures_kind_check
  check (kind in ('pin', 'client_lookup', 'extensions_lookup', 'link_request', 'booking_check'));

commit;

-- Should print: true
select pg_get_constraintdef(oid) like '%link_request%'
   and pg_get_constraintdef(oid) like '%booking_check%' as link_requests_allowed
  from pg_constraint
 where conname = 'auth_failures_kind_check';
