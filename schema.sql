-- Honest Distraction Tracker: Supabase (Postgres) schema
-- Run this once in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
-- Every row belongs to one signed-in user. Row Level Security makes sure
-- each user can read and change only their own rows.

create table if not exists public.distractions (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  logged_at      timestamptz not null default now(),
  local_day      date not null,                                   -- your local calendar day (IST)
  local_hour     smallint not null check (local_hour between 0 and 23),
  distraction    text not null check (char_length(distraction) between 1 and 80),
  grp            text check (char_length(grp) <= 40),             -- Devices, Work inputs, Inner noise ...
  force          text check (force in ('Threat', 'Cue', 'Fog')),
  minutes        integer not null default 0 check (minutes between 0 and 600),
  outcome        text not null check (outcome in ('gave in', 'resisted')),
  trigger_note   text check (char_length(trigger_note) <= 200),
  antidote_used  boolean not null default false,
  created_at     timestamptz not null default now()
);

-- Fast range queries per user (day, week, month, 6 months, year).
create index if not exists distractions_user_day_idx
  on public.distractions (user_id, local_day desc);

alter table public.distractions enable row level security;

drop policy if exists "Own rows: select" on public.distractions;
drop policy if exists "Own rows: insert" on public.distractions;
drop policy if exists "Own rows: update" on public.distractions;
drop policy if exists "Own rows: delete" on public.distractions;

create policy "Own rows: select" on public.distractions
  for select to authenticated using ((select auth.uid()) = user_id);

create policy "Own rows: insert" on public.distractions
  for insert to authenticated with check ((select auth.uid()) = user_id);

create policy "Own rows: update" on public.distractions
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Own rows: delete" on public.distractions
  for delete to authenticated using ((select auth.uid()) = user_id);

-- Optional: a daily summary view you can query in the SQL editor or from reports.
-- security_invoker makes the view respect the RLS policies above.
create or replace view public.distraction_daily
with (security_invoker = true) as
select
  user_id,
  local_day,
  count(*)                                         as entries,
  sum(minutes)                                     as minutes_lost,
  count(*) filter (where outcome = 'resisted')     as resisted,
  count(*) filter (where outcome = 'gave in')      as gave_in
from public.distractions
group by user_id, local_day;
