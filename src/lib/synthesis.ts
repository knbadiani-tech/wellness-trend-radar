import { supabase } from './supabaseClient';

type TrendRow = {
  id: string;
  name: string;
  velocity: number;
  market_potential: number;
  competition_count: number;
  fssai_status: string;
  tos_score: number | null;
};

type SignalRow = {
  platform: 'google_trends' | 'reddit' | 'youtube';
  keyword: string;
  raw_text: string | null;
  interest_score: number | null;
  created_at: string;
};

type FounderBriefOutput = {
  signal_summary: string;
  unlock: string;
  sku_strategy: string;
  target_price_inr: number;
  revenue_projection_12m_inr: number;
  roi_12m_pct: number;
  reddit_pain_points: string[];
  one_page_brief: string;
};

const HIGH_SCORING_TOS_THRESHOLD = 8.0;
const USD_TO_INR = 83;
const DEFAULT_BRIEF_MODEL = 'gpt-5.3-codex';
const SOM_CAPTURE_MIN = 0.03;
const SOM_CAPTURE_MAX = 0.07;

function normalizeKeyword(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function extractOutputText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    return '';
  }

  const typed = payload as {
    output_text?: string;
    output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  };

  if (typed.output_text && typed.output_text.trim()) {
    return typed.output_text;
  }

  return (typed.output ?? [])
    .flatMap((item) => item.content ?? [])
    .filter((content) => content.type === 'output_text' && content.text)
    .map((content) => content.text)
    .join('\n')
    .trim();
}

async function getHighScoringTrends(): Promise<TrendRow[]> {
  const { data, error } = await supabase
    .from('trends')
    .select('id, name, velocity, market_potential, competition_count, fssai_status, tos_score')
    .gt('tos_score', HIGH_SCORING_TOS_THRESHOLD)
    .order('tos_score', { ascending: false });

  if (error) {
    throw new Error(`Failed to load trends: ${error.message}`);
  }

  return (data ?? []) as TrendRow[];
}

async function getSignalsForTrend(trendName: string): Promise<SignalRow[]> {
  const keyword = normalizeKeyword(trendName);

  const { data, error } = await supabase
    .from('signals')
    .select('platform, keyword, raw_text, interest_score, created_at')
    .eq('region', 'IN')
    .ilike('keyword', `%${keyword}%`)
    .order('created_at', { ascending: false })
    .limit(250);

  if (error) {
    throw new Error(`Failed to load signals for ${trendName}: ${error.message}`);
  }

  return (data ?? []) as SignalRow[];
}

function inferGrowthSignal(trend: TrendRow, signals: SignalRow[]): string {
  const googleSignals = signals.filter((signal) => signal.platform === 'google_trends');

  for (const signal of googleSignals) {
    const raw = signal.raw_text ?? '';
    const pct = raw.match(/\+?([0-9]{2,6}(?:\.[0-9]+)?)\s*%/i);
    if (pct) {
      return `${trend.name} searches up ${pct[1]}% (Google Trends)`;
    }

    if (/breakout/i.test(raw)) {
      return `${trend.name} searches flagged as Google Trends Breakout (~5000%+)`;
    }
  }

  return `${trend.name} velocity proxy indicates ~${Math.round(trend.velocity)}% growth equivalent`;
}

function fallbackPainPoints(redditRawTexts: string[]): string[] {
  const joined = redditRawTexts.join('\n').toLowerCase();
  const points: string[] = [];

  if (joined.includes('too expensive') || joined.includes('expensive')) {
    points.push('Too expensive for monthly repeat purchase');
  }
  if (joined.includes('only available abroad') || joined.includes('not available in india')) {
    points.push('Only available abroad / weak India distribution');
  }
  if (joined.includes('chemical smell') || joined.includes('artificial smell')) {
    points.push('Chemical smell reduces product trust');
  }
  if (joined.includes('side effect') || joined.includes('irritation') || joined.includes('breakout')) {
    points.push('Side-effect sensitivity and consistency concerns');
  }

  if (!points.length) {
    points.push('Affordable, trusted India-first alternatives are limited');
  }

  return points.slice(0, 3);
}

async function extractTopRedditPainPoints(keyword: string, signals: SignalRow[]): Promise<string[]> {
  const redditRawTexts = signals
    .filter((signal) => signal.platform === 'reddit')
    .map((signal) => signal.raw_text ?? '')
    .filter(Boolean)
    .slice(0, 30);

  if (!redditRawTexts.length) {
    return ['No dominant Reddit pain point cluster found'];
  }

  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_BRIEF_MODEL ?? DEFAULT_BRIEF_MODEL;

  if (!apiKey) {
    return fallbackPainPoints(redditRawTexts);
  }

  const prompt = `Extract the top 3 user pain points from Indian Reddit discussions for keyword: ${keyword}.
Prioritize pain points that create D2C opportunity (price, availability, quality, format).
Return strict JSON only:
{"pain_points": ["point 1", "point 2", "point 3"]}

Text snippets:
${redditRawTexts.join('\n---\n')}`;

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      input: prompt,
      max_output_tokens: 220
    })
  });

  if (!response.ok) {
    return fallbackPainPoints(redditRawTexts);
  }

  const payload = await response.json();
  const text = extractOutputText(payload) || '{}';

  try {
    const parsed = JSON.parse(text) as { pain_points?: string[] };
    const points = (parsed.pain_points ?? []).map((p) => p.trim()).filter(Boolean).slice(0, 3);
    return points.length ? points : fallbackPainPoints(redditRawTexts);
  } catch {
    return fallbackPainPoints(redditRawTexts);
  }
}

function isFssaiCategoryA(status: string): boolean {
  return /category\s*a/i.test(status);
}

function computeRevenueAndRoi(trend: TrendRow): { revenue12mInr: number; roiPct: number; captureBand: string } {
  // market_potential is persisted in bn USD from scoring.ts
  const somBnUsd = trend.market_potential;
  const annualRevenueUsd = somBnUsd * 1_000_000_000;

  const launchCostInr = 12_000_000 + trend.competition_count * 350_000;
  const annualRevenueInr = annualRevenueUsd * USD_TO_INR;
  const roiPct = ((annualRevenueInr - launchCostInr) / launchCostInr) * 100;

  return {
    revenue12mInr: Math.round(annualRevenueInr),
    roiPct: Number(roiPct.toFixed(1)),
    captureBand: `${Math.round(SOM_CAPTURE_MIN * 100)}-${Math.round(SOM_CAPTURE_MAX * 100)}%`
  };
}

function fallbackBrief(
  trend: TrendRow,
  growthSignal: string,
  painPoints: string[]
): FounderBriefOutput {
  const revenue = computeRevenueAndRoi(trend);
  const unlock = isFssaiCategoryA(trend.fssai_status)
    ? 'FSSAI July 2025 Ayurveda Aahara Category A enables lower-friction launch sequencing for 2026.'
    : 'Ingredient appears outside explicit Category A fast-track, so plan additional regulatory lead time.';

  const sku = trend.name.includes('oil')
    ? 'Avaleha-style gel + companion serum stack with ₹449 entry SKU'
    : 'Functional gummies (women-focused) with ₹399 starter SKU';

  const onePage = [
    `# Founder Brief: ${trend.name}`,
    '',
    '## The Signal',
    `${growthSignal}. Top Reddit pain points: ${painPoints.join('; ')}.`,
    '',
    '## The Unlock',
    unlock,
    '',
    '## The SKU',
    `${sku}. Price target under ₹500 for mass-premium conversion.`,
    '',
    '## The Revenue',
    `12-month projection at ${revenue.captureBand} SOM band: ₹${revenue.revenue12mInr.toLocaleString('en-IN')} revenue; ROI ${revenue.roiPct}%.`
  ].join('\n');

  return {
    signal_summary: `${growthSignal}. Reddit pain points: ${painPoints.join('; ')}.`,
    unlock,
    sku_strategy: sku,
    target_price_inr: sku.includes('449') ? 449 : 399,
    revenue_projection_12m_inr: revenue.revenue12mInr,
    roi_12m_pct: revenue.roiPct,
    reddit_pain_points: painPoints,
    one_page_brief: onePage
  };
}

async function generateFounderBrief(
  trend: TrendRow,
  growthSignal: string,
  painPoints: string[]
): Promise<FounderBriefOutput> {
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_BRIEF_MODEL ?? DEFAULT_BRIEF_MODEL;

  if (!apiKey) {
    return fallbackBrief(trend, growthSignal, painPoints);
  }

  const revenue = computeRevenueAndRoi(trend);

  const prompt = `Draft a 1-page Founder Brief for an Indian D2C wellness launch.

Inputs:
- Trend: ${trend.name}
- TOS: ${trend.tos_score ?? 'N/A'}
- Signal: ${growthSignal}
- Top Reddit pain points: ${painPoints.join(' | ')}
- FSSAI status: ${trend.fssai_status}
- SOM-based 12m revenue estimate (INR): ${revenue.revenue12mInr}
- SOM capture band baseline: ${revenue.captureBand}

Requirements:
1) The Signal: quantify interest and include top 3 Reddit pain points.
2) The Unlock: explicitly cite FSSAI July 2025 Ayurveda Aahara Category A status as the reason launch can happen now (or note if absent).
3) The SKU: recommend a specific format (e.g., Gummies or Avaleha-style gel) with target price under INR 500.
4) The Revenue: include 12-month revenue and ROI based on SOM figures.

Return strict JSON only:
{
  "signal_summary": "...",
  "unlock": "...",
  "sku_strategy": "...",
  "target_price_inr": 399,
  "revenue_projection_12m_inr": 123456789,
  "roi_12m_pct": 123.4,
  "reddit_pain_points": ["...", "...", "..."],
  "one_page_brief": "..."
}`;

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      input: prompt,
      max_output_tokens: 700
    })
  });

  if (!response.ok) {
    return fallbackBrief(trend, growthSignal, painPoints);
  }

  const payload = await response.json();
  const text = extractOutputText(payload) || '{}';

  try {
    const parsed = JSON.parse(text) as FounderBriefOutput;
    if (!parsed.signal_summary || !parsed.unlock || !parsed.sku_strategy || !parsed.one_page_brief) {
      return fallbackBrief(trend, growthSignal, painPoints);
    }

    return {
      signal_summary: parsed.signal_summary,
      unlock: parsed.unlock,
      sku_strategy: parsed.sku_strategy,
      target_price_inr: Math.min(499, Math.max(199, Math.round(parsed.target_price_inr || 399))),
      revenue_projection_12m_inr: Math.max(0, Math.round(parsed.revenue_projection_12m_inr || revenue.revenue12mInr)),
      roi_12m_pct: Number((parsed.roi_12m_pct ?? revenue.roiPct).toFixed(1)),
      reddit_pain_points: (parsed.reddit_pain_points ?? painPoints).slice(0, 3),
      one_page_brief: parsed.one_page_brief
    };
  } catch {
    return fallbackBrief(trend, growthSignal, painPoints);
  }
}

function buildMarketGap(brief: FounderBriefOutput): string {
  return [
    `The Unlock: ${brief.unlock}`,
    `The SKU: ${brief.sku_strategy} (Target price: ₹${brief.target_price_inr})`,
    `The Revenue: 12-month revenue ₹${brief.revenue_projection_12m_inr.toLocaleString('en-IN')}; ROI ${brief.roi_12m_pct}%`,
    '',
    brief.one_page_brief
  ].join('\n');
}

export async function synthesizeOpportunityBriefs(): Promise<void> {
  const trends = await getHighScoringTrends();

  if (trends.length === 0) {
    console.log('No high-scoring trends with TOS > 8.0 found.');
    return;
  }

  const rows: Array<{
    trend_id: string;
    signal_summary: string;
    market_gap: string;
    revenue_projection: number;
  }> = [];

  for (const trend of trends) {
    const signals = await getSignalsForTrend(trend.name);
    const growthSignal = inferGrowthSignal(trend, signals);
    const painPoints = await extractTopRedditPainPoints(trend.name, signals);
    const brief = await generateFounderBrief(trend, growthSignal, painPoints);

    rows.push({
      trend_id: trend.id,
      signal_summary: brief.signal_summary,
      market_gap: buildMarketGap(brief),
      revenue_projection: brief.revenue_projection_12m_inr
    });
  }

  const { error } = await supabase.from('opportunity_briefs').upsert(rows, {
    onConflict: 'trend_id'
  });

  if (error) {
    throw new Error(`Failed to upsert opportunity briefs: ${error.message}`);
  }

  console.log(`Synthesis complete. Upserted ${rows.length} opportunity briefs.`);
}
