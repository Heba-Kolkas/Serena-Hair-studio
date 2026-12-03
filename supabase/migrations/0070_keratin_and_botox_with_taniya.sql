-- 0070 - Keratin Treatment and Hair Botox are back, booked with Taniya on Instagram.
--
-- Asked for on 3 December 2026. 0016 took both off the site when the salon
-- stopped offering them. Taniya does them again, and takes the bookings
-- herself on her Instagram, the way 0005 had it:
-- 1. Both are on the booking page again, in their own category, with their
--    old lengths (150 and 120 minutes) and "price on consultation". Choosing
--    one sends the client to Taniya's Instagram (services.external_booking_url);
--    nothing about them can be booked through this system - the booking rules
--    refuse any service with that link, online and in the staff panel, and the
--    staff panel's New booking list leaves them out.
-- 2. Every Instagram link on the team page loses the share-sheet tracking tags
--    (?igsh=..., &utm_source=qr), like the rest of the site's links.
--
-- Run it whole in the Supabase SQL editor. Safe to run twice.

begin;

-- 1. The two services
insert into services (name, name_no, category, price_from, price_on_consultation,
                      duration_minutes, image_url, color, featured, sort_order, active,
                      external_booking_url, external_booking_label)
select v.name, v.name_no, 'Keratin & Hair Treatments', null, true,
       v.minutes, './html/Pics/Covers/keratin-and-treatments.jpeg', v.color, false, v.sort, true,
       'https://www.instagram.com/lavellaprofessional', 'Book on Instagram'
  from (values
    ('Keratin Treatment', 'Keratinbehandling', 150, '#6FAF7A', 20),
    ('Hair Botox',        'Hår Botox',         120, '#549260', 21)
  ) as v(name, name_no, minutes, color, sort)
 where not exists (select 1 from services s where s.name = v.name);

-- Run a second time, or if someone had added them by hand: still Taniya's.
update services
   set external_booking_url = 'https://www.instagram.com/lavellaprofessional',
       external_booking_label = 'Book on Instagram',
       category = 'Keratin & Hair Treatments',
       active = true
 where name in ('Keratin Treatment', 'Hair Botox');

-- 2. Instagram links without tracking tags
update staff set instagram = regexp_replace(instagram, '\?.*$', '')
 where instagram ~ '^https://www\.instagram\.com/[^?]+\?';
update staff set external_booking_url = regexp_replace(external_booking_url, '\?.*$', '')
 where external_booking_url ~ '^https://www\.instagram\.com/[^?]+\?';

commit;

-- Should print: 2, true, true
select
  (select count(*) from services
    where name in ('Keratin Treatment', 'Hair Botox') and active
      and external_booking_url = 'https://www.instagram.com/lavellaprofessional') as taniya_services,
  not exists (select 1 from staff
               where instagram like '%?%' or external_booking_url like 'https://www.instagram.com/%?%') as instagram_links_clean,
  not exists (select 1 from staff_services ss join services s on s.id = ss.service_id
               where s.name in ('Keratin Treatment', 'Hair Botox')) as not_bookable_here;
