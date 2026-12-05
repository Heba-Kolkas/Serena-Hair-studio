-- 0089 - An email to the salon when the email limit is close or was hit
-- (5 December 2026, asked by the salon).
--
-- Resend's free plan sends at most 100 emails a day (the day runs on UTC, so
-- it resets at 01:00 Norwegian time, 02:00 in summer) and 3,000 a month.
-- Once the limit is reached nothing more can be sent that day - not even a
-- warning - so the warnings come before and after:
--
--   * 80 emails sent today          -> "close to the daily limit"
--   * 2,700 emails sent this month  -> "close to the monthly limit"
--   * emails refused by the limit   -> the morning after the reset, how many
--                                      could not be sent (they show in the
--                                      panel as "emails not sent")
--
-- Each warning goes once, to the address the Hano list goes to, or to
-- app_settings 'alert_email' if that is set. The limits can be changed with
-- 'email_day_limit' and 'email_month_limit' (for example after upgrading).
-- hano-mail checks every ten minutes and sends them (v4).
--
-- Counted: every email to a client (sent_messages), every Hano list and
-- "Update Hano" email, and these warnings themselves.
--
-- Safe to run again. The check at the bottom should show three "true".

create table if not exists email_limit_alerts (
  key     text primary key,          -- 'day:2026-12-05', 'month:2026-12', 'over:2026-12-04'
  sent_at timestamptz not null default now()
);
alter table email_limit_alerts enable row level security;

create or replace function email_usage(p_from timestamptz, p_to timestamptz)
returns int language sql stable security definer set search_path = public as $$
  select (
      (select count(*) from sent_messages
        where channel = 'email' and status = 'sent' and created_at >= p_from and created_at < p_to)
    + (select count(distinct sent_at) from hano_digest_log where sent_at >= p_from and sent_at < p_to)
    + (select count(distinct sent_at) from hano_alerts where sent_at >= p_from and sent_at < p_to)
    + (select count(*) from email_limit_alerts where sent_at >= p_from and sent_at < p_to)
  )::int;
$$;

create or replace function email_limit_due()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_today  date := (now() at time zone 'UTC')::date;
  v_day    timestamptz := (now() at time zone 'UTC')::date::timestamp at time zone 'UTC';
  v_month  timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  v_day_limit   int := coalesce((select nullif(value, '')::int from app_settings where key = 'email_day_limit'), 100);
  v_month_limit int := coalesce((select nullif(value, '')::int from app_settings where key = 'email_month_limit'), 3000);
  v_to text := coalesce(nullif(trim((select value from app_settings where key = 'alert_email')), ''),
                        (select value from app_settings where key = 'hano_email'));
  v_used_today int := email_usage(v_day, now());
  v_used_month int := email_usage(v_month, now());
  v_stopped int;
  v_alerts jsonb := '[]'::jsonb;
begin
  if v_used_today >= ceil(v_day_limit * 0.8)
     and not exists (select 1 from email_limit_alerts where key = 'day:' || v_today) then
    v_alerts := v_alerts || jsonb_build_object('key', 'day:' || v_today, 'kind', 'near_day',
      'used', v_used_today, 'limit', v_day_limit);
  end if;

  if v_used_month >= ceil(v_month_limit * 0.9)
     and not exists (select 1 from email_limit_alerts where key = 'month:' || to_char(now() at time zone 'UTC', 'YYYY-MM')) then
    v_alerts := v_alerts || jsonb_build_object('key', 'month:' || to_char(now() at time zone 'UTC', 'YYYY-MM'), 'kind', 'near_month',
      'used', v_used_month, 'limit', v_month_limit);
  end if;

  -- Yesterday's emails that the limit refused (Resend answers "quota"),
  -- each counted once however often it was tried. Sent after 07:00 Oslo.
  select count(distinct coalesce(booking_id::text, '') || coalesce(message_key, '') || coalesce(recipient, ''))
    into v_stopped from sent_messages
   where status = 'failed' and error ilike '%quota%'
     and created_at >= v_day - interval '1 day' and created_at < v_day;
  if v_stopped > 0 and (now() at time zone 'Europe/Oslo')::time >= '07:00'
     and not exists (select 1 from email_limit_alerts where key = 'over:' || (v_today - 1)) then
    v_alerts := v_alerts || jsonb_build_object('key', 'over:' || (v_today - 1), 'kind', 'over',
      'stopped', v_stopped, 'limit', v_day_limit, 'day', v_today - 1);
  end if;

  return jsonb_build_object('to', v_to, 'alerts', v_alerts,
    'used_today', v_used_today, 'used_month', v_used_month,
    'day_limit', v_day_limit, 'month_limit', v_month_limit);
end; $$;

create or replace function email_limit_alert_sent(p_key text)
returns void language sql security definer set search_path = public as $$
  insert into email_limit_alerts (key) values (p_key) on conflict (key) do nothing;
$$;

-- Only hano-mail (the service role) calls these.
grant execute on function email_usage(timestamptz, timestamptz) to service_role;
grant execute on function email_limit_due() to service_role;
grant execute on function email_limit_alert_sent(text) to service_role;
revoke all on function email_usage(timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function email_limit_due() from public, anon, authenticated;
revoke all on function email_limit_alert_sent(text) from public, anon, authenticated;

-- ═══ CHECK ═══
select
  exists (select 1 from pg_proc where proname = 'email_limit_due')                        as limit_check_on,
  not has_function_privilege('anon', 'email_limit_due()', 'execute')                       as closed_to_public,
  (email_limit_due() ->> 'used_today') is not null                                          as counts_today;
