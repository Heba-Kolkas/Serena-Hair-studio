-- 0111: the Hano sync covers every future appointment, not only the next 3 weeks.
--
-- 0110 only took appointments up to 20 days ahead, because Hano's list of
-- upcoming appointments stops at 21 days. Further ahead the sync finds the
-- client's appointment through the client's own list in Hano, and Hano will
-- not put two appointments on the same stylist at once, so no duplicates.
--
-- Safe to run twice. The check at the bottom should show "true" once.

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

select pg_temp.patch_fn('hano_sync_claim(integer)'::regprocedure,
  $a$and b.date between v_today and v_today + 20$a$,
  $b$and b.date >= v_today$b$);

-- Check
select position('v_today + 20' in pg_get_functiondef('hano_sync_claim(integer)'::regprocedure)) = 0 as all_dates;
