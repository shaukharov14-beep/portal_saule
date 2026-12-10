import { batchPost } from '@/lib/onec/http';
import { shipmentSchema, upsertShipment } from '@/lib/onec/documents';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = batchPost('shipments', shipmentSchema, (s) => s.guid, upsertShipment);
