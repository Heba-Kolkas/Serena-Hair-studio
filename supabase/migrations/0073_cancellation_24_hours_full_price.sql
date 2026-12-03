-- 0073 - Cancellation policy: 24 hours, full price.
--
-- Asked for on 3 December 2026. Until now: cancel at least 48 hours ahead, or
-- half the price is charged. From now: at least 24 hours ahead, or the full
-- price is charged - the same for not turning up.
--
-- 1. The two numbers every fee is worked out from (get_cancellation_policy):
--    notice 24 hours, fee 100 percent. The panel's cancel button, My
--    Appointments and the emails all read these, so they all change at once.
-- 2. A new version of the terms clients tick when they book. Each booking
--    keeps the version it was made under. There were no upcoming client
--    bookings when this was written, so nobody is moved onto terms they did
--    not agree to.
--
-- Run it whole in the Supabase SQL editor. Safe to run twice.

begin;

update app_settings set value = '24' where key = 'cancellation_notice_hours';
update app_settings set value = '100' where key = 'cancellation_fee_percent';
insert into app_settings (key, value)
select 'cancellation_notice_hours', '24'
 where not exists (select 1 from app_settings where key = 'cancellation_notice_hours');
insert into app_settings (key, value)
select 'cancellation_fee_percent', '100'
 where not exists (select 1 from app_settings where key = 'cancellation_fee_percent');

insert into booking_terms (version, text_no, text_en, effective_from)
select 2,
       'Avbestilling må skje senest 24 timer før timen. Avbestiller du senere enn dette, '
       || 'eller ikke møter opp, faktureres full pris for behandlingen.',
       'Cancellations must be made at least 24 hours before your appointment. If you cancel '
       || 'later than that, or do not turn up, the full price of the service is charged.',
       now()
 where not exists (select 1 from booking_terms where version = 2);

commit;

-- Should print: 24, 100, 2, true
select p.notice_hours, p.fee_percent,
       (select version from get_current_booking_terms()) as terms_version,
       (select text_en like '%24 hours%full price%' from get_current_booking_terms()) as terms_say_it
  from get_cancellation_policy() p;
