import { batchPost } from '@/lib/onec/http';
import { balanceSchema, upsertBalance } from '@/lib/onec/documents';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('balances', balanceSchema, (b) => b.contract_guid, upsertBalance);
