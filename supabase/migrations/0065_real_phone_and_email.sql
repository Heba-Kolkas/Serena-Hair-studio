-- 0065 - Only real-looking phone numbers and email addresses are saved.
--
-- The booking page, the waiting list and the staff panel already check both
-- with full number rules (js/contact-check.js). This is the same rule kept by
-- the database, so a request that skips the page cannot save "12", "ab" or
-- "x@x" either. It applies to new appointments, waiting-list entries and
-- extension orders, and whenever a phone or email is changed. Details
-- already saved are left alone, and an empty value stays allowed ("forget a
-- client" empties them).
--
-- Phone: Norwegian mobile (8 digits starting 4 or 9, with or without +47),
-- or + country code and 8-15 digits. Spaces, dots, dashes and brackets are
-- ignored; 00 counts as +.
-- Email: something@domain.ext - no spaces, one @, a domain made of proper
-- parts and an extension of two or more letters.
--
-- Run it whole in the Supabase SQL editor.

begin;

create or replace function contact_phone_ok(p text)
returns boolean language sql immutable set search_path = public as $$
  with d as (select regexp_replace(regexp_replace(coalesce(p, ''), '[[:space:]()./-]', '', 'g'), '^00', '+') as x)
  select case
           when x = '' then true
           when x ~ '^\+47' then substr(x, 4) ~ '^[49][0-9]{7}$'
           when x ~ '^[0-9]{8}$' then x ~ '^[49]'
           else x ~ '^\+[1-9][0-9]{7,14}$'
         end
    from d;
$$;

create or replace function contact_email_ok(p text)
returns boolean language sql immutable set search_path = public as $$
  select coalesce(p, '') = ''
      or (length(p) between 6 and 254
          and length(split_part(p, '@', 1)) between 1 and 64
          and p ~ '^[A-Za-z0-9!#$%&''*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&''*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+([A-Za-z]{2,63}|xn--[A-Za-z0-9-]{2,59})$');
$$;

create or replace function tg_contact_check()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (tg_op = 'INSERT' or new.customer_phone is distinct from old.customer_phone)
     and not contact_phone_ok(new.customer_phone) then
    raise exception 'Please give a real mobile number: 8 digits for a Norwegian number, or + and the country code'
      using errcode = 'check_violation';
  end if;
  if (tg_op = 'INSERT' or new.customer_email is distinct from old.customer_email)
     and not contact_email_ok(new.customer_email) then
    raise exception 'Please give a real email address, like name@example.com'
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;

create or replace trigger bookings_contact_check
  before insert or update of customer_phone, customer_email on bookings
  for each row execute function tg_contact_check();
create or replace trigger waitlist_contact_check
  before insert or update of customer_phone, customer_email on waitlist_entries
  for each row execute function tg_contact_check();
create or replace trigger extension_orders_contact_check
  before insert or update of customer_phone, customer_email on extension_orders
  for each row execute function tg_contact_check();

commit;

-- Should print: true, false, true, false
select contact_phone_ok('+47 912 34 567') as real_phone, contact_phone_ok('12') as junk_phone,
       contact_email_ok('ada@gmail.com') as real_email, contact_email_ok('x@x') as junk_email;
