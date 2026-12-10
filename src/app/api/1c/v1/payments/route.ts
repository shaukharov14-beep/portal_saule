import { batchPost } from '@/lib/onec/http';
import { paymentSchema, upsertPayment } from '@/lib/onec/documents';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('payments', paymentSchema, (p) => p.guid, upsertPayment);
