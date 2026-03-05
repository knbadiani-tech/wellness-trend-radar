import { supabase } from './supabaseClient';

type SourcePlatform = 'google_trends' | 'reddit';

type SignalInsert = {
  platform: SourcePlatform;
  keyword: string;
  region: string;
  raw_text: string;
  interest_score: number;
};

type GoogleTrendsQuery = {
  query: string;
  value: string | number;
};

type RedditPost = {
  id: string;
  subreddit: string;
  title: string;
  selftext: string;
  score: number;
  num_comments: number;
  created_utc: number;
  permalink: string;
  author: string;
};

type RedditListingResponse = {
  data?: {
    children?: Array<{
      data?: Partial<RedditPost>;
    }>;
  };
};

const INDIA_REGION = 'IN';
const GOOGLE_TRENDS_TERMS = ['health', 'beauty'] as const;
const REDDIT_SUBREDDITS = ['IndianSkincareAddicts', 'FitnessIndia'] as const;
const REDDIT_KEYWORDS = ['Sea Moss', 'Psychobiotics', 'Rosemary Oil'] as const;
const REDDIT_SEARCH_WINDOW = 'month';
const REDDIT_SEARCH_LIMIT = 50;
const INSERT_BATCH_SIZE = 100;

const SPAM_PATTERNS = [
  /\b(use code|coupon|promo code|discount|limited offer|buy now|shop now)\b/i,
  /\b(dm me|message me|whatsapp|telegram|contact me)\b/i,
  /\b(sponsored|collab|affiliate|paid partnership)\b/i,
  /\b(amazon\.in|flipkart|myntra|nykaa|meesho)\b/i,
  /\b(link in bio|swipe up|order now)\b/i
];

function assertEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function clampScore(value: number): number {
  return Math.max(1, Math.min(100, Number(value.toFixed(2))));
}

function normalizeKeyword(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function parseBreakoutValue(value: string | number): boolean {
  if (typeof value === 'number') {
    return value >= 5000;
  }

  const normalized = value.toString().trim().toLowerCase();
  if (normalized === 'breakout') {
    return true;
  }

  const numeric = Number(normalized.replace(/[%+,]/g, ''));
  return Number.isFinite(numeric) && numeric >= 5000;
}

/**
 * NOTE:
 * Google Trends has no stable public official JSON API.
 * This integration expects a proxy endpoint that returns:
 * { queries: [{ query: string, value: "Breakout" | "+5300%" | 5300 }, ...] }
 */
async function fetchGoogleTrendsBreakoutQueries(term: string): Promise<string[]> {
  const endpoint = assertEnv('GOOGLE_TRENDS_PROXY_URL');
  const apiKey = assertEnv('GOOGLE_TRENDS_API_KEY');

  const url = new URL(endpoint);
  url.searchParams.set('term', term);
  url.searchParams.set('geo', INDIA_REGION);
  url.searchParams.set('type', 'breakout');

  const response = await fetch(url.toString(), {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(`Google Trends request failed (${response.status} ${response.statusText})`);
  }

  const payload = (await response.json()) as { queries?: GoogleTrendsQuery[] };
  const queries = payload.queries ?? [];

  return Array.from(
    new Set(
      queries
        .filter((entry) => entry.query && parseBreakoutValue(entry.value))
        .map((entry) => normalizeKeyword(entry.query))
    )
  );
}

async function getRedditAccessToken(): Promise<string> {
  const clientId = assertEnv('REDDIT_CLIENT_ID');
  const clientSecret = assertEnv('REDDIT_CLIENT_SECRET');
  const userAgent = process.env.REDDIT_USER_AGENT ?? 'wellness-trend-radar/1.0';

  const response = await fetch('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': userAgent
    },
    body: new URLSearchParams({ grant_type: 'client_credentials' }).toString()
  });

  if (!response.ok) {
    throw new Error(`Reddit auth failed (${response.status} ${response.statusText})`);
  }

  const payload = (await response.json()) as { access_token?: string };
  if (!payload.access_token) {
    throw new Error('Reddit auth succeeded without access_token');
  }

  return payload.access_token;
}

async function fetchRedditKeywordPosts(keyword: string, accessToken: string): Promise<RedditPost[]> {
  const userAgent = process.env.REDDIT_USER_AGENT ?? 'wellness-trend-radar/1.0';
  const posts: RedditPost[] = [];

  for (const subreddit of REDDIT_SUBREDDITS) {
    const url = new URL(`https://oauth.reddit.com/r/${subreddit}/search`);
    url.searchParams.set('q', keyword);
    url.searchParams.set('restrict_sr', '1');
    url.searchParams.set('sort', 'new');
    url.searchParams.set('limit', String(REDDIT_SEARCH_LIMIT));
    url.searchParams.set('t', REDDIT_SEARCH_WINDOW);
    url.searchParams.set('type', 'link');

    const response = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': userAgent,
        Accept: 'application/json'
      }
    });

    if (!response.ok) {
      console.warn(`Reddit request failed for r/${subreddit} (${response.status})`);
      continue;
    }

    const payload = (await response.json()) as RedditListingResponse;
    const children = payload.data?.children ?? [];

    for (const child of children) {
      const data = child.data;
      if (!data?.id || !data.title || !data.permalink || !data.author) {
        continue;
      }

      posts.push({
        id: data.id,
        subreddit,
        title: data.title,
        selftext: data.selftext ?? '',
        score: data.score ?? 0,
        num_comments: data.num_comments ?? 0,
        created_utc: data.created_utc ?? 0,
        permalink: data.permalink,
        author: data.author
      });
    }
  }

  return posts;
}

function isMarketingSpam(post: RedditPost): boolean {
  const text = `${post.title}\n${post.selftext}`.trim();
  if (!text) {
    return true;
  }

  if (SPAM_PATTERNS.some((pattern) => pattern.test(text))) {
    return true;
  }

  const wordCount = (text.match(/\b[\w'-]+\b/g) ?? []).length;
  const uppercaseCount = (text.match(/[A-Z]/g) ?? []).length;
  const hashtagCount = (text.match(/#[\w-]+/g) ?? []).length;
  const linkCount = (text.match(/https?:\/\//g) ?? []).length;

  if (hashtagCount >= 8 || linkCount >= 3) {
    return true;
  }

  if (wordCount > 0 && uppercaseCount / Math.max(text.length, 1) > 0.35) {
    return true;
  }

  return false;
}

function fallbackInterestScore(post: RedditPost): number {
  const ageHours = Math.max((Date.now() / 1000 - post.created_utc) / 3600, 1);
  const upvoteVelocity = Math.max(post.score, 0) / ageHours;
  const commentDepth = Math.max(post.num_comments, 0);
  const score = upvoteVelocity * 0.65 + commentDepth * 0.35;
  return clampScore(score);
}

function extractTextFromResponsesApi(payload: unknown): string {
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

  const fragments: string[] = [];
  for (const item of typed.output ?? []) {
    for (const content of item.content ?? []) {
      if (content.type === 'output_text' && content.text) {
        fragments.push(content.text);
      }
    }
  }

  return fragments.join('\n').trim();
}

async function scoreWithCodexReasoning(post: RedditPost): Promise<number> {
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_REASONING_MODEL ?? 'gpt-5.2-codex';

  if (!apiKey) {
    return fallbackInterestScore(post);
  }

  const ageHours = Math.max((Date.now() / 1000 - post.created_utc) / 3600, 1);
  const prompt = `Score this Indian wellness trend signal on a 1-100 scale.\n\nData:\n- subreddit: r/${post.subreddit}\n- title: ${post.title}\n- body: ${post.selftext || '(empty)'}\n- upvotes: ${post.score}\n- comments: ${post.num_comments}\n- age_hours: ${ageHours.toFixed(2)}\n\nRubric:\n- prioritize sustained engagement (comments) and rapid upvote growth\n- penalize low-context posts and obvious hype\n\nReturn strict JSON only: {"interest_score": number}.`;

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      input: prompt,
      max_output_tokens: 120
    })
  });

  if (!response.ok) {
    console.warn(`Codex scoring unavailable (${response.status}); fallback applied.`);
    return fallbackInterestScore(post);
  }

  const payload = await response.json();
  const text = extractTextFromResponsesApi(payload);

  try {
    const parsed = JSON.parse(text) as { interest_score?: number };
    if (typeof parsed.interest_score !== 'number' || Number.isNaN(parsed.interest_score)) {
      return fallbackInterestScore(post);
    }

    return clampScore(parsed.interest_score);
  } catch {
    return fallbackInterestScore(post);
  }
}

function buildRawTextFromReddit(post: RedditPost): string {
  return [
    `title: ${post.title}`,
    `body: ${post.selftext || '(empty)'}`,
    `subreddit: r/${post.subreddit}`,
    `author: ${post.author}`,
    `permalink: https://reddit.com${post.permalink}`,
    `upvotes: ${post.score}`,
    `comments: ${post.num_comments}`
  ].join('\n');
}

async function storeSignals(signals: SignalInsert[]): Promise<void> {
  if (signals.length === 0) {
    return;
  }

  for (let index = 0; index < signals.length; index += INSERT_BATCH_SIZE) {
    const batch = signals.slice(index, index + INSERT_BATCH_SIZE);
    const { error } = await supabase.from('signals').insert(batch);
    if (error) {
      throw new Error(`Supabase insert failed: ${error.message}`);
    }
  }
}

export async function ingestSignals(): Promise<void> {
  const signalBuffer: SignalInsert[] = [];

  for (const term of GOOGLE_TRENDS_TERMS) {
    const breakoutQueries = await fetchGoogleTrendsBreakoutQueries(term);
    for (const query of breakoutQueries) {
      signalBuffer.push({
        platform: 'google_trends',
        keyword: query,
        region: INDIA_REGION,
        raw_text: `Google Trends breakout query for ${term} in India`,
        interest_score: 95
      });
    }
  }

  const redditToken = await getRedditAccessToken();
  const seenPostIds = new Set<string>();

  for (const keyword of REDDIT_KEYWORDS) {
    const posts = await fetchRedditKeywordPosts(keyword, redditToken);

    for (const post of posts) {
      if (seenPostIds.has(post.id) || isMarketingSpam(post)) {
        continue;
      }
      seenPostIds.add(post.id);

      const interestScore = await scoreWithCodexReasoning(post);
      signalBuffer.push({
        platform: 'reddit',
        keyword,
        region: INDIA_REGION,
        raw_text: buildRawTextFromReddit(post),
        interest_score: interestScore
      });
    }
  }

  await storeSignals(signalBuffer);
  console.log(`Ingestion complete. Stored ${signalBuffer.length} signals in Supabase.`);
}
