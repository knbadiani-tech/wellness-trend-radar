import { ingestSignals } from '@/lib/ingestion';
import { scoreTrendsAndUpsert } from '@/lib/scoring';
import { synthesizeOpportunityBriefs } from '@/lib/synthesis';

export async function POST() {
  try {
    await ingestSignals();
    await scoreTrendsAndUpsert();
    await synthesizeOpportunityBriefs();

    return Response.json({ ok: true, message: 'Radar refreshed successfully' });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown refresh failure';
    return Response.json({ ok: false, message }, { status: 500 });
  }
}
