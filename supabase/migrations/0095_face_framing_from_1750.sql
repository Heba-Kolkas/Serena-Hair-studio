-- 0095 - Face Framing Highlights costs from 1,750 NOK (was 1,000-1,500)
-- (8 December 2026, asked by the salon). Appointments already booked keep the
-- price they were booked at.
--
-- Safe to run more than once. The check at the bottom should show "true".

update services set price_from = 1750, price_to = null, price_is_from = true
 where name = 'Face Framing Highlights';

select price_from = 1750 and price_to is null and price_is_from as face_framing_from_1750
  from services where name = 'Face Framing Highlights';
