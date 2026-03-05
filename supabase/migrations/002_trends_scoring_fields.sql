alter table public.trends
  add column if not exists tos_score numeric(10,2),
  add column if not exists trend_category text;

create unique index if not exists ux_trends_name on public.trends(name);

create index if not exists idx_trends_tos_score on public.trends(tos_score);
create index if not exists idx_trends_trend_category on public.trends(trend_category);
