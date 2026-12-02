-- 0066 - Removes database parts that nothing uses any more.
--
-- After the staff panel clean-up (commit 6cb2e2b) no page, script or edge
-- function calls these, and no other database function or scheduled job
-- does either (checked 2 December 2026). They are taken out so they cannot
-- be called from outside the site.
--
-- 1. The staff list (start / finish times), taken out of the panel in
--    ba64fb4. Its table had no lines in it when this was written, so no
--    record is lost. The two staff columns that marked who was on the list
--    go too.
-- 2. Old helpers whose screens are gone: revenue, "mark as paid", the
--    old blocked-time list, the waiting list screens, the "please call us"
--    list editor, unsold gaps, sending a fee invoice, and editing an
--    extension order from the panel.
--
-- Kept on purpose: every other table with data in it (invoices, the waiting
-- list, the "please call us" list and the rest), client_must_call (the
-- booking page asks it) and leave_waitlist (the "leave the waiting list"
-- link in emails uses it).
--
-- This cannot be undone from here: the functions would have to be put back
-- from their old migration files. Run it whole in the Supabase SQL editor.

begin;

-- 1. Staff list
drop function if exists staff_list_today(text);
drop function if exists staff_list_start(text, uuid);
drop function if exists staff_list_finish(text, uuid, time without time zone);
drop function if exists staff_list_report(text, date, date);
drop function if exists admin_staff_list_add(text, uuid, date, time without time zone, time without time zone, text);
drop function if exists admin_staff_list_void(text, bigint, text);
drop function if exists admin_staff_list_people(text, uuid, boolean, text);

drop table if exists staff_attendance;          -- takes its trigger and indexes with it
drop function if exists tg_staff_attendance_keep();

drop index if exists staff_list_code_unique;
alter table staff drop column if exists on_staff_list;
alter table staff drop column if exists staff_list_code;

-- 2. Helpers whose screens are gone
drop function if exists admin_complete_booking(text, uuid, numeric);
drop function if exists admin_get_revenue(text, date, date);
drop function if exists admin_get_blocked_slots(text, date);
drop function if exists admin_waitlist(text);
drop function if exists admin_remove_from_waitlist(text, uuid, text);
drop function if exists admin_gate_candidates(text, integer);
drop function if exists admin_set_client_gate(text, text, text, boolean, text);
drop function if exists admin_unsold_gaps(text, integer);
drop function if exists staff_invoice_for_fee(text, uuid, numeric);
drop function if exists staff_mark_invoice_sent(text, uuid);
drop function if exists staff_set_extension_order_status(text, uuid, text);
drop function if exists staff_update_extension_order(text, uuid, text, text, text, text, numeric, numeric, boolean, text, uuid);

commit;

-- Should print: 0, 0, 0, true, true
select
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'staff_list_today', 'staff_list_start', 'staff_list_finish', 'staff_list_report',
      'admin_staff_list_add', 'admin_staff_list_void', 'admin_staff_list_people',
      'tg_staff_attendance_keep', 'admin_complete_booking', 'admin_get_revenue',
      'admin_get_blocked_slots', 'admin_waitlist', 'admin_remove_from_waitlist',
      'admin_gate_candidates', 'admin_set_client_gate', 'admin_unsold_gaps',
      'staff_invoice_for_fee', 'staff_mark_invoice_sent',
      'staff_set_extension_order_status', 'staff_update_extension_order')) as old_functions_left,
  (select count(*) from information_schema.tables
    where table_schema = 'public' and table_name = 'staff_attendance') as staff_list_table_left,
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'staff'
      and column_name in ('on_staff_list', 'staff_list_code')) as staff_list_columns_left,
  to_regprocedure('public.client_must_call(text, uuid)') is not null as booking_check_kept,
  exists (select 1 from pg_proc where proname = 'leave_waitlist') as leave_link_kept;
