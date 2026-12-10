import { batchPost } from '@/lib/onec/http';
import { productSchema, upsertProduct } from '@/lib/onec/catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('products', productSchema, (p) => p.guid, upsertProduct);
