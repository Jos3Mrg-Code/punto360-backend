-- Trazabilidad de pagos a proveedor: origen del pago y enlace al movimiento de caja que generó
ALTER TABLE "purchase_payments" ADD COLUMN IF NOT EXISTS "payment_source" TEXT;

ALTER TABLE "cash_movements" ADD COLUMN IF NOT EXISTS "reference_id" UUID;
ALTER TABLE "cash_movements" ADD COLUMN IF NOT EXISTS "reference_type" TEXT;
