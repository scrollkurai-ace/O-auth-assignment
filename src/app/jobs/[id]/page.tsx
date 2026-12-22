import { notFound } from 'next/navigation';
import { getJob } from '@/lib/db';
import { JobStreamView } from '@/components/JobStreamView';

export const dynamic = 'force-dynamic';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function JobPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!UUID_REGEX.test(id)) {
    notFound();
  }

  const job = await getJob(id);
  if (!job) {
    notFound();
  }

  return (
    <JobStreamView
      initialJob={{
        id: job.id,
        input: job.input,
        useCaseKey: job.use_case,
        status: job.status,
        stage: job.stage,
        events: job.events_json,
        guideSlug: job.guide_slug,
        error: job.error,
      }}
    />
  );
}
