import { batchPost } from '@/lib/onec/http';
import { rateKey, rateSchema, upsertRate } from '@/lib/onec/catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('currency-rates', rateSchema, rateKey, upsertRate);
