-- 0097 - Toner and soft styling included in the balayage services; the toner
-- add-on is +500 (8 December 2026, asked by the salon).
--
--   * Balayage / Highlights, Half Head Foil, Full Head Foil, Reverse Balayage
--     and Face Framing Highlights say "Toner and soft styling included" under
--     the name on the booking page (none of them has a toner add-on).
--   * The Toner add-on stays on Root Touch-Up and All-Over Color (the only two
--     services that have it) and is now +500 NOK instead of from 1,250.
--     Appointments already booked keep the price they were booked at.
--
-- Safe to run more than once. The check at the bottom should show three "true".

update services
   set description = 'Toner and soft styling included',
       description_no = 'Toner og lett styling inkludert'
 where name in ('Balayage / Highlights', 'Half Head Foil', 'Full Head Foil', 'Reverse Balayage', 'Face Framing Highlights');

update addons set price = 500, price_is_from = false, kind = 'addon'
 where id = '6e303171-be66-4465-91b1-f08f34272fa1';

-- ═══ CHECK ═══
select
  (select count(*) from services where description = 'Toner and soft styling included') = 5                    as five_say_included,
  not exists (select 1 from service_addons sa join services s on s.id = sa.service_id
               where sa.addon_id = '6e303171-be66-4465-91b1-f08f34272fa1'
                 and s.name not in ('Root Touch-Up', 'All-Over Color'))                                          as toner_addon_only_root_allover,
  (select price = 500 and not price_is_from from addons where id = '6e303171-be66-4465-91b1-f08f34272fa1')       as toner_addon_500;
