-- 0093 - A haircut added to a Toner costs 950 NOK (8 December 2026, asked by
-- the salon: "the price of the haircut add-on ONLY in toner will be +950
-- instead of +500").
--
-- The Haircut add-on was one row shared by nine services. Toner now has its
-- own "Haircut" add-on at 950; the other eight (balayage, foils, root touch-up,
-- all-over colour, reverse balayage, extensions) keep the shared one at 500.
-- The booking page, the panel and the booking rules all read the add-ons per
-- service, so nothing else changes. Appointments already booked keep the
-- price they were booked at.
--
-- Safe to run more than once. The check at the bottom should show two "true".

do $$
declare v_toner uuid; v_old uuid := '5077316f-bf07-4886-8ffd-ee7bfb6c6280'; v_new uuid;
begin
  select id into v_toner from services where name = 'Toner';
  -- Already made by an earlier run?
  select a.id into v_new from service_addons sa join addons a on a.id = sa.addon_id
   where sa.service_id = v_toner and a.name = 'Haircut' and a.id <> v_old;
  if v_new is null then
    insert into addons (name, name_no, price, price_is_from, price_on_consultation, kind,
                        requires_confirmation, exclusive_group, requires_service_id, active, sort_order)
    select name, name_no, 950, price_is_from, price_on_consultation, kind,
           requires_confirmation, exclusive_group, requires_service_id, active, sort_order
      from addons where id = v_old
    returning id into v_new;
    insert into service_addons (service_id, addon_id, sort_order)
    select v_toner, v_new, sort_order from service_addons where service_id = v_toner and addon_id = v_old;
  end if;
  delete from service_addons where service_id = v_toner and addon_id = v_old;
end $$;

-- ═══ CHECK ═══
select
  (select max(a.price) from service_addons sa join addons a on a.id = sa.addon_id join services s on s.id = sa.service_id
    where s.name = 'Toner' and a.name = 'Haircut') = 950                                          as toner_haircut_950,
  (select count(*) from service_addons where addon_id = '5077316f-bf07-4886-8ffd-ee7bfb6c6280') = 8
  and (select price from addons where id = '5077316f-bf07-4886-8ffd-ee7bfb6c6280') = 500          as other_services_still_500;
