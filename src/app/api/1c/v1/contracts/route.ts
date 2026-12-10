import { batchPost } from '@/lib/onec/http';
import { contractSchema, upsertContract } from '@/lib/onec/catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('contracts', contractSchema, (c) => c.guid, upsertContract);
