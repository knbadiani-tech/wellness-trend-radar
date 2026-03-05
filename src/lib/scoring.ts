import { supabase } from './supabaseClient';

type SignalRow = {
  id: string;
  platform: 'google_trends' | 'reddit' | 'youtube';
  keyword: string;
  region: string;
  raw_text: string | null;
  interest_score: number | null;
  created_at: string;
};

type TrendCategory = 'Real Trend' | 'Fleeting Fad' | 'Watchlist';

type ComputedTrend = {
  name: string;
  velocity: number;
  market_potential: number;
  competition_count: number;
  fssai_status: string;
  tos_score: number;
  trend_category: TrendCategory;
};

type CodexBonusResult = {
  bonus: number;
  rationale: string;
};

const INDIA_URBAN_WALLET_BN_USD = 80;
const SOM_CAPTURE_RATE_MIN = 0.03;
const SOM_CAPTURE_RATE_MAX = 0.07;
const BASE_REGULATORY_FRICTION = 1;
const DEFAULT_AMAZON_COMPETITION = 8;

// Minimal canonicalized ingredient set for FSSAI Ayurveda Aahara Category A (July 2025)
// Keep extendable as the official list evolves.
const FSSAI_AYURVEDA_AAHARA_CATEGORY_A = new Set<string>([
  'ashwagandha',
  'amla',
  'turmeric',
  'ginger',
  'giloy',
  'tulsi',
  'shatavari',
  'brahmi',
  'moringa',
  'aloe vera',
  'fennel',
  'cinnamon'
]);

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeKeyword(keyword: string): string {
  return keyword.trim().toLowerCase().replace(/\s+/g, ' ');
}

function inferVelocityFromGoogleSignal(signal: SignalRow): number {
  const text = `${signal.raw_text ?? ''}`;
  const breakout = /breakout/i.test(text);
  const pctMatch = text.match(/\+?([0-9]{2,6}(?:\.[0-9]+)?)\s*%/i);

  if (pctMatch) {
    return Number(pctMatch[1]);
  }

  if (breakout) {
    return 5000;
  }

  return clamp(signal.interest_score ?? 0, 0, 100) * 20;
}

function computeSOMMarketPotential(velocityPct: number): number {
  const normalizedVelocity = clamp(velocityPct / 5000, 0, 1);
  const captureRate =
    SOM_CAPTURE_RATE_MIN + (SOM_CAPTURE_RATE_MAX - SOM_CAPTURE_RATE_MIN) * normalizedVelocity;

  // Return SOM in billion USD scale for stable, comparable TOS math.
  return INDIA_URBAN_WALLET_BN_USD * captureRate;
}

async function fetchAmazonBrandCount(keyword: string): Promise<number> {
  const endpoint = process.env.AMAZON_SEARCH_PROXY_URL;
  const apiKey = process.env.AMAZON_SEARCH_API_KEY;

  if (!endpoint || !apiKey) {
    return DEFAULT_AMAZON_COMPETITION;
  }

  const url = new URL(endpoint);
  url.searchParams.set('site', 'amazon.in');
  url.searchParams.set('q', keyword);

  const response = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json'
    }
  });

  if (!response.ok) {
    return DEFAULT_AMAZON_COMPETITION;
  }

  const payload = (await response.json()) as { brands?: string[]; count?: number };

  if (typeof payload.count === 'number') {
    return Math.max(0, Math.floor(payload.count));
  }

  if (Array.isArray(payload.brands)) {
    return new Set(payload.brands.map((b) => b.trim().toLowerCase()).filter(Boolean)).size;
  }

  return DEFAULT_AMAZON_COMPETITION;
}

function computeRegulatoryFriction(keyword: string): { friction: number; status: string } {
  const normalized = normalizeKeyword(keyword);
  const inCategoryA = Array.from(FSSAI_AYURVEDA_AAHARA_CATEGORY_A).some(
    (ingredient) => normalized.includes(ingredient)
  );

  if (inCategoryA) {
    return { friction: 0, status: 'Category A (July 2025) - Fast-track' };
  }

  return { friction: BASE_REGULATORY_FRICTION, status: 'Not in Category A - Standard review' };
}

async function getSignals(): Promise<SignalRow[]> {
  const { data, error } = await supabase
    .from('signals')
    .select('id, platform, keyword, region, raw_text, interest_score, created_at')
    .eq('region', 'IN');

  if (error) {
    throw new Error(`Failed to load signals: ${error.message}`);
  }

  return (data ?? []) as SignalRow[];
}

async function codexDemandPainBonus(keyword: string, redditTexts: string[]): Promise<CodexBonusResult> {
  if (!redditTexts.length) {
    return { bonus: 0, rationale: 'No Reddit signals found' };
  }

  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_REASONING_MODEL ?? 'gpt-5.2-codex';

  if (!apiKey) {
    const joined = redditTexts.join('\n').toLowerCase();
    const hasPain =
      joined.includes('too expensive') ||
      joined.includes('expensive') ||
      joined.includes('only available abroad') ||
      joined.includes('not available in india');

    return {
      bonus: hasPain ? 2 : 0,
      rationale: hasPain ? 'Heuristic detected pricing/availability complaint' : 'No complaint phrase detected'
    };
  }

  const prompt = `You are classifying buyer pain in Indian wellness discussions for keyword: ${keyword}.

Review the Reddit raw text snippets and decide whether there is clear complaint signal that products are "too expensive" or "only available abroad".

Return strict JSON only:
{"bonus": 2.0 or 0.0, "rationale": "short reason"}

Snippets:
${redditTexts.slice(0, 20).join('\n---\n')}`;

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model,
      input: prompt,
      max_output_tokens: 120
    })
  });

  if (!response.ok) {
    return { bonus: 0, rationale: `Model unavailable (${response.status})` };
  }

  const payload = (await response.json()) as {
    output_text?: string;
    output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
  };

  const outputText =
    payload.output_text ||
    (payload.output ?? [])
      .flatMap((item) => item.content ?? [])
      .filter((c) => c.type === 'output_text' && c.text)
      .map((c) => c.text)
      .join('\n') ||
    '{}';

  try {
    const parsed = JSON.parse(outputText) as { bonus?: number; rationale?: string };
    return {
      bonus: parsed.bonus === 2 ? 2 : 0,
      rationale: parsed.rationale ?? 'No rationale provided'
    };
  } catch {
    return { bonus: 0, rationale: 'Could not parse model JSON' };
  }
}

function categorizeTos(tos: number): TrendCategory {
  if (tos > 8.0) {
    return 'Real Trend';
  }
  if (tos < 4.0) {
    return 'Fleeting Fad';
  }
  return 'Watchlist';
}

export async function scoreTrendsAndUpsert(): Promise<void> {
  const signals = await getSignals();

  const byKeyword = new Map<string, SignalRow[]>();
  for (const signal of signals) {
    const keyword = normalizeKeyword(signal.keyword);
    if (!byKeyword.has(keyword)) {
      byKeyword.set(keyword, []);
    }
    byKeyword.get(keyword)!.push(signal);
  }

  const computed: ComputedTrend[] = [];

  for (const [keyword, keywordSignals] of byKeyword.entries()) {
    const googleSignals = keywordSignals.filter((s) => s.platform === 'google_trends');
    if (googleSignals.length === 0) {
      continue;
    }

    const redditSignals = keywordSignals.filter((s) => s.platform === 'reddit');

    const velocity = Math.max(...googleSignals.map(inferVelocityFromGoogleSignal));
    const marketPotential = computeSOMMarketPotential(velocity);
    const competitionCount = await fetchAmazonBrandCount(keyword);

    // low competition should lower denominator
    const competitionIntensity = competitionCount < 5 ? 0.5 : competitionCount;

    const { friction: regulatoryFriction, status: fssaiStatus } = computeRegulatoryFriction(keyword);
    const codexBonus = await codexDemandPainBonus(
      keyword,
      redditSignals.map((s) => s.raw_text ?? '').filter(Boolean)
    );

    const denominator = competitionIntensity + regulatoryFriction;
    const tosScore =
      (velocity * marketPotential) / Math.max(denominator, 0.25) / 1000 + codexBonus.bonus;

    computed.push({
      name: keyword,
      velocity,
      market_potential: marketPotential,
      competition_count: competitionCount,
      fssai_status: `${fssaiStatus}; bonus=${codexBonus.bonus.toFixed(1)} (${codexBonus.rationale})`,
      tos_score: Number(tosScore.toFixed(2)),
      trend_category: categorizeTos(tosScore)
    });
  }

  if (!computed.length) {
    console.log('No trends computed from current signals.');
    return;
  }

  const { error } = await supabase.from('trends').upsert(computed, { onConflict: 'name' });
  if (error) {
    throw new Error(`Failed to upsert trends: ${error.message}`);
  }

  console.log(`Trend scoring complete. Upserted ${computed.length} trends.`);
}
