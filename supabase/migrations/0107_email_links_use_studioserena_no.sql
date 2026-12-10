-- 0107 - Email links go to www.studioserena.no (10 December 2026, the salon:
-- "yes switch").
--
--   * Every button and link in our emails (view or cancel, book this time,
--     leave the waiting list, the staff emails' panel links) was built from
--     one setting that still said studio-serena.vercel.app. Clients saw that
--     address instead of the salon's own.
--   * Now it is https://www.studioserena.no. Checked first: the booking page,
--     private appointment links, waiting-list links and the panel all open
--     there, on the newest version of the site.
--   * Emails already sent keep their old links, which still work.
--   * If the domain ever drops off Vercel again, the links stop working until
--     it is reconnected - switch back by setting site_url to
--     https://studio-serena.vercel.app.
--
-- Safe to run more than once. The check at the bottom should show one "true".

update app_settings set value = 'https://www.studioserena.no' where key = 'site_url';
insert into app_settings (key, value)
select 'site_url', 'https://www.studioserena.no'
where not exists (select 1 from app_settings where key = 'site_url');

-- The fallback, used only if the setting is ever emptied.
create or replace function get_site_url()
returns text language sql stable security definer set search_path = public as $$
  select coalesce(
    nullif(rtrim((select value from app_settings where key = 'site_url'), '/'), ''),
    'https://www.studioserena.no'
  );
$$;

-- ═══ CHECK ═══
select get_site_url() = 'https://www.studioserena.no' as email_links_use_studioserena_no;
