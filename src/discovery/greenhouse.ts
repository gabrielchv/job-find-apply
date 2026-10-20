// Greenhouse discovery via the public boards API (free JSON, no auth).
import type { JobPosting } from '../types.js';
import { buildId, htmlToText, normalizeCommon } from './normalize.js';

interface GreenhouseJob {
  id: number;
  title: string;
  company_name: string;
  location: { name: string | null };
  absolute_url: string;
  content: string;
  first_published: string | null;
  updated_at: string | null;
  metadata?: { name: string; value: string | null; value_type: string }[];
}

function toPosting(j: GreenhouseJob): JobPosting {
  const workplaceType = j.metadata?.find((m) => /tipo de (contratação|trabalho|vaga)|workplace|modelo/i.test(m.name))?.value ?? null;
  return normalizeCommon({
    id: buildId('gh', j.id),
    title: j.title,
    company: j.company_name || 'unknown',
    location: j.location?.name || 'Brasil',
    description: htmlToText(j.content || ''),
    apply_url: j.absolute_url,
    source: 'greenhouse',
    posted_at: j.first_published || j.updated_at,
    deadline: null,
    workplaceType: workplaceType,
  });
}

export async function searchGreenhouse(board: string): Promise<JobPosting[]> {
  const url = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(board)}/jobs?content=true`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'User-Agent': 'job_find_apply/0.1' } });
  } catch (e) {
    console.error(`greenhouse fetch failed (${board}): ${(e as Error).message}`);
    return [];
  }
  if (!res.ok) {
    console.error(`greenhouse board ${board} returned ${res.status}`);
    return [];
  }
  const json = (await res.json()) as { jobs?: GreenhouseJob[] };
  return (json.jobs || []).map(toPosting);
}
