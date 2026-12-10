import { batchPost } from '@/lib/onec/http';
import { taxDocKey, taxDocSchema, upsertTaxDoc } from '@/lib/onec/documents';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('tax-documents', taxDocSchema, taxDocKey, upsertTaxDoc);
