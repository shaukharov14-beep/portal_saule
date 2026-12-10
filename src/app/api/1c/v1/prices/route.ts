import { batchPost } from '@/lib/onec/http';
import { priceKey, priceSchema, upsertPrice } from '@/lib/onec/catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('prices', priceSchema, priceKey, upsertPrice);
