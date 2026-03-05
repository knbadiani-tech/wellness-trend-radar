create extension if not exists "pgcrypto";

create table if not exists public.signals (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('google_trends', 'reddit', 'youtube')),
  keyword text not null,
  region text not null default 'IN',
  raw_text text,
  interest_score numeric(6,2),
  created_at timestamptz not null default now()
);

create table if not exists public.trends (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  velocity numeric(8,2) not null,
  market_potential numeric(12,2) not null,
  competition_count integer not null default 0,
  fssai_status text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.opportunity_briefs (
  id uuid primary key default gen_random_uuid(),
  trend_id uuid not null references public.trends(id) on delete cascade,
  signal_summary text not null,
  market_gap text not null,
  revenue_projection numeric(12,2) not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_signals_platform_keyword on public.signals(platform, keyword);
create index if not exists idx_trends_name on public.trends(name);
create index if not exists idx_opportunity_briefs_trend_id on public.opportunity_briefs(trend_id);
