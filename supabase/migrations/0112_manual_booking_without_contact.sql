-- 0112: a booking typed in by the salon needs no name, phone or email.
--
-- New booking in the panel (staff_book_manual) no longer asks for a name, and
-- an empty phone or email is saved as empty instead of being refused. With no
-- email nothing is emailed (enqueue_message already skips those), and the
-- Hano sync adds the client to Hano as "Kunde".
-- Editing such an appointment later can leave the name empty too, but a name
-- that is there cannot be wiped (same rule as the phone number).
--
-- Safe to run twice. The check at the bottom should show "true" three times.

create or replace function pg_temp.patch_fn(p_fn regprocedure, p_from text, p_to text)
returns void language plpgsql as $$
declare v_def text := pg_get_functiondef(p_fn);
begin
  if position(p_to in v_def) > 0 then return; end if;          -- already done
  if position(p_from in v_def) = 0 then
    raise exception 'Could not find the text to change in %: %', p_fn, p_from;
  end if;
  execute replace(v_def, p_from, p_to);
end; $$;

-- New booking: no name needed. (One line at a time: the live functions were
-- saved with Windows line endings.)
select pg_temp.patch_fn('staff_book_manual(text,uuid,uuid,date,time,time,text,text,text,text,uuid[],boolean,boolean,boolean)'::regprocedure,
  $a$if coalesce(trim(p_customer_name), '') = '' then raise exception 'A name is required'; end if;$a$,
  $b$-- Name, phone and email may all be left empty (0112).$b$);

-- ...and empty boxes are saved as empty, not as nothing (the columns need a value).
select pg_temp.patch_fn('staff_book_manual(text,uuid,uuid,date,time,time,text,text,text,text,uuid[],boolean,boolean,boolean)'::regprocedure,
  $a$p_service_id, p_staff_id, trim(p_customer_name),$a$,
  $b$p_service_id, p_staff_id, trim(coalesce(p_customer_name, '')),$b$);
select pg_temp.patch_fn('staff_book_manual(text,uuid,uuid,date,time,time,text,text,text,text,uuid[],boolean,boolean,boolean)'::regprocedure,
  $a$nullif(trim(coalesce(p_customer_email, '')), ''), nullif(trim(coalesce(p_customer_phone, '')), ''),$a$,
  $b$trim(coalesce(p_customer_email, '')), trim(coalesce(p_customer_phone, '')),$b$);

-- Editing: an appointment that never had a name can stay without one.
select pg_temp.patch_fn('staff_update_booking_contact(text,uuid,text,text)'::regprocedure,
  $a$  if v_name = '' then raise exception 'Write the client''s name'; end if;$a$,
  $b$  if v_name = '' and coalesce(trim(v_b.customer_name), '') <> '' then raise exception 'Write the client''s name'; end if;$b$);

-- Check
select position('A name is required' in pg_get_functiondef('staff_book_manual(text,uuid,uuid,date,time,time,text,text,text,text,uuid[],boolean,boolean,boolean)'::regprocedure)) = 0 as no_name_needed,
       position('nullif(trim(coalesce(p_customer_email' in pg_get_functiondef('staff_book_manual(text,uuid,uuid,date,time,time,text,text,text,text,uuid[],boolean,boolean,boolean)'::regprocedure)) = 0 as empty_saved_as_empty,
       position('v_name = '''' and coalesce' in pg_get_functiondef('staff_update_booking_contact(text,uuid,text,text)'::regprocedure)) > 0 as edit_keeps_empty_name;
