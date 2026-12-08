-- 0096 - Face Framing Highlights: toner included, extensions add-ons, from
-- 1,750 NOK (8 December 2026, asked by the salon).
--
--   * The Toner add-on is taken off: toner is part of the service. The
--     booking page says "Toner included" under the name (description).
--   * The two extensions add-ons are added, as on the other colour services:
--     ticking one sends the client to Instagram (extensions are arranged
--     there and booked by hand), and a booking made with them is 4 hours.
--   * From 1,750 NOK (the same as 0095, so 0095 need not be run separately).
--
-- Safe to run more than once. The check at the bottom should show three "true".

do $$
declare v_id uuid;
begin
  select id into v_id from services where name = 'Face Framing Highlights';

  update services
     set price_from = 1750, price_to = null, price_is_from = true,
         description = 'Toner included', description_no = 'Toner er inkludert',
         duration_with_extensions_minutes = 240
   where id = v_id;

  -- Toner off.
  delete from service_addons where service_id = v_id and addon_id = '6e303171-be66-4465-91b1-f08f34272fa1';

  -- Extensions (50g) and (100-150g) on.
  insert into service_addons (service_id, addon_id, sort_order)
  select v_id, a.id, a.sort_order from addons a
   where a.id in ('443de73d-42ce-4c6c-9363-d2515ceeeb27', '431da0c6-921b-4709-af1b-f39f7a8e54d6')
     and not exists (select 1 from service_addons x where x.service_id = v_id and x.addon_id = a.id);
end $$;

-- ═══ CHECK ═══
select
  (select price_from = 1750 and price_to is null and price_is_from from services where name = 'Face Framing Highlights')  as from_1750,
  (select description = 'Toner included' from services where name = 'Face Framing Highlights')                            as says_toner_included,
  (select string_agg(a.name, ', ' order by sa.sort_order) from service_addons sa join addons a on a.id = sa.addon_id
     join services s on s.id = sa.service_id where s.name = 'Face Framing Highlights')
    = 'Haircut, Grey Coverage, Extensions (50g), Extensions (100-150g)'                                                     as addons_right;
