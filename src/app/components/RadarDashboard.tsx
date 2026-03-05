'use client';

import { useState } from 'react';

type Trend = {
  id: string;
  name: string;
  velocity: number;
  tos_score: number | null;
  trend_category: string | null;
  fssai_status: string;
};

type Brief = {
  trend_id: string;
  signal_summary: string;
  market_gap: string;
  revenue_projection: number;
};

type Props = {
  trends: Trend[];
  briefs: Brief[];
};

const palette = {
  sage: '#B2AC88',
  blue: '#4A6982',
  neutral: '#F5F5F5'
};

function velocityBadge(velocity: number): string {
  if (velocity >= 5000) {
    return 'Breakout';
  }
  return `+${Math.round(velocity)}% Growth`;
}

function parseBriefSections(marketGap: string): {
  unlock: string;
  sku: string;
  revenue: string;
} {
  const unlock = marketGap.match(/The Unlock:\s*(.*)/i)?.[1] ?? 'Regulatory analysis pending';
  const sku = marketGap.match(/The SKU:\s*(.*)/i)?.[1] ?? 'SKU strategy pending';
  const revenue = marketGap.match(/The Revenue:\s*(.*)/i)?.[1] ?? 'Revenue forecast pending';

  return { unlock, sku, revenue };
}

export default function RadarDashboard({ trends, briefs }: Props) {
  const [selectedTrendId, setSelectedTrendId] = useState<string | null>(trends[0]?.id ?? null);
  const [refreshing, setRefreshing] = useState(false);
  const selectedTrend = trends.find((trend) => trend.id === selectedTrendId) ?? null;
  const selectedBrief = briefs.find((brief) => brief.trend_id === selectedTrendId) ?? null;

  async function refreshRadar() {
    setRefreshing(true);
    try {
      const response = await fetch('/api/radar/refresh', { method: 'POST' });
      if (!response.ok) {
        throw new Error('Refresh pipeline failed');
      }
      window.location.reload();
    } catch (error) {
      console.error(error);
      alert('Unable to refresh radar at this moment. Please retry.');
      setRefreshing(false);
    }
  }

  return (
    <main className="min-h-screen" style={{ background: palette.neutral, color: '#10222e' }}>
      <section className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-6 py-10 xl:grid-cols-[1.2fr_0.8fr]">
        <div>
          <header className="mb-6 rounded-2xl border border-slate-300 bg-white p-6 shadow-sm">
            <p className="text-xs uppercase tracking-[0.2em] text-slate-500">Science-Led Wellness Intelligence</p>
            <h1 className="mt-2 text-4xl font-semibold" style={{ color: palette.blue }}>
              High-Authority Wellness Radar
            </h1>
            <p className="mt-2 max-w-3xl text-slate-600">
              Top 10 validated trends for Indian D2C founders, combining breakout momentum, regulatory timing,
              competitive whitespace, and founder-ready execution insights.
            </p>
            <button
              type="button"
              onClick={refreshRadar}
              disabled={refreshing}
              className="mt-5 rounded-xl px-5 py-2.5 font-medium text-white transition"
              style={{ backgroundColor: refreshing ? '#7f8fa0' : palette.blue }}
            >
              {refreshing ? 'Refreshing Radar…' : 'Refresh Radar'}
            </button>
          </header>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {trends.map((trend, index) => {
              const isSelected = trend.id === selectedTrendId;
              const isCategoryA = /category\s*a/i.test(trend.fssai_status);
              return (
                <button
                  key={trend.id}
                  type="button"
                  onClick={() => setSelectedTrendId(trend.id)}
                  className="rounded-2xl border bg-white p-5 text-left shadow-sm transition hover:shadow-md"
                  style={{ borderColor: isSelected ? palette.blue : '#cbd5e1' }}
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Trend #{index + 1}</p>
                  <h2 className="mt-2 text-xl font-semibold" style={{ color: palette.blue }}>
                    {trend.name}
                  </h2>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <span
                      className="rounded-full px-3 py-1 text-xs font-semibold"
                      style={{ backgroundColor: '#e2eef6', color: palette.blue }}
                    >
                      {velocityBadge(trend.velocity)}
                    </span>
                    {isCategoryA ? (
                      <span className="rounded-full px-3 py-1 text-xs font-semibold" style={{ backgroundColor: '#ece8d8' }}>
                        Category A
                      </span>
                    ) : null}
                    <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
                      TOS {trend.tos_score?.toFixed(2) ?? '—'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <aside className="h-fit rounded-2xl border border-slate-300 bg-white p-6 shadow-sm xl:sticky xl:top-6">
          <h3 className="text-xs uppercase tracking-[0.2em] text-slate-500">Opportunity Brief View</h3>
          <h2 className="mt-2 text-2xl font-semibold" style={{ color: palette.blue }}>
            {selectedTrend?.name ?? 'Select a trend'}
          </h2>

          {selectedBrief ? (
            <div className="mt-6 space-y-5 text-sm text-slate-700">
              <section>
                <h4 className="font-semibold" style={{ color: palette.blue }}>
                  The Signal
                </h4>
                <p className="mt-1 leading-relaxed">{selectedBrief.signal_summary}</p>
              </section>

              <section>
                <h4 className="font-semibold" style={{ color: palette.blue }}>
                  The Unlock
                </h4>
                <p className="mt-1 leading-relaxed">{parseBriefSections(selectedBrief.market_gap).unlock}</p>
              </section>

              <section>
                <h4 className="font-semibold" style={{ color: palette.blue }}>
                  The SKU Strategy
                </h4>
                <p className="mt-1 leading-relaxed">{parseBriefSections(selectedBrief.market_gap).sku}</p>
              </section>

              <section>
                <h4 className="font-semibold" style={{ color: palette.blue }}>
                  The Revenue Forecast
                </h4>
                <p className="mt-1 leading-relaxed">{parseBriefSections(selectedBrief.market_gap).revenue}</p>
                <p className="mt-2 font-semibold">₹{selectedBrief.revenue_projection.toLocaleString('en-IN')}</p>
              </section>
            </div>
          ) : (
            <p className="mt-6 text-sm text-slate-500">No founder brief available for this trend yet.</p>
          )}
        </aside>
      </section>
    </main>
  );
}
