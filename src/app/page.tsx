import RadarDashboard from './components/RadarDashboard';
import { supabase } from '@/lib/supabaseClient';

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

async function loadData(): Promise<{ trends: Trend[]; briefs: Brief[] }> {
  const [{ data: trends, error: trendsError }, { data: briefs, error: briefsError }] = await Promise.all([
    supabase
      .from('trends')
      .select('id, name, velocity, tos_score, trend_category, fssai_status')
      .order('tos_score', { ascending: false })
      .limit(10),
    supabase.from('opportunity_briefs').select('trend_id, signal_summary, market_gap, revenue_projection')
  ]);

  if (trendsError) {
    throw new Error(`Could not load trends: ${trendsError.message}`);
  }

  if (briefsError) {
    throw new Error(`Could not load briefs: ${briefsError.message}`);
  }

  return {
    trends: (trends ?? []) as Trend[],
    briefs: (briefs ?? []) as Brief[]
  };
}

export default async function Home() {
  const { trends, briefs } = await loadData();
  return <RadarDashboard trends={trends} briefs={briefs} />;
}
