import { batchPost } from '@/lib/onec/http';
import { counterpartySchema, upsertCounterparty } from '@/lib/onec/catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('counterparties', counterpartySchema, (c) => c.guid, upsertCounterparty);
