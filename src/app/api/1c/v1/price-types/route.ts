import { batchPost } from '@/lib/onec/http';
import { priceTypeSchema, upsertPriceType } from '@/lib/onec/catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('price-types', priceTypeSchema, (p) => p.guid, upsertPriceType);
