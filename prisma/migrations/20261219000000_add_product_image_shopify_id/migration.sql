-- Id de la foto en Shopify, para sincronizar las fotos de productos publicados
ALTER TABLE "product_images" ADD COLUMN IF NOT EXISTS "shopify_image_id" TEXT;
