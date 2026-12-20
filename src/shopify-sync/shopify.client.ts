import { Injectable, Logger } from '@nestjs/common';

/** Credenciales de una tienda Shopify — vienen de la DB por empresa */
export interface ShopifyConfig {
  store: string;
  token: string;
  locationId: string;
  companyId: string;
}

/** Construye un ShopifyConfig desde una fila de companies */
export function shopifyConfigFromCompany(company: {
  id: string;
  shopify_store: string | null;
  shopify_token: string | null;
  shopify_location_id: string | null;
}): ShopifyConfig | null {
  if (!company.shopify_store || !company.shopify_token || !company.shopify_location_id) return null;
  return {
    store: company.shopify_store,
    token: company.shopify_token,
    locationId: company.shopify_location_id,
    companyId: company.id,
  };
}

const API_VERSION = '2024-01';

@Injectable()
export class ShopifyClient {
  private readonly logger = new Logger(ShopifyClient.name);

  private lastCall = 0;
  private async throttle() {
    const MIN_GAP_MS = 550;
    const waited = Date.now() - this.lastCall;
    if (waited < MIN_GAP_MS) {
      await new Promise((r) => setTimeout(r, MIN_GAP_MS - waited));
    }
    this.lastCall = Date.now();
  }

  async request<T = any>(
    cfg: ShopifyConfig,
    path: string,
    init: { method?: string; body?: any } = {},
  ): Promise<T> {
    await this.throttle();

    const res = await fetch(`https://${cfg.store}/admin/api/${API_VERSION}/${path}`, {
      method: init.method ?? 'GET',
      headers: {
        'X-Shopify-Access-Token': cfg.token,
        'Content-Type': 'application/json',
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });

    if (res.status === 429) {
      const retryAfter = Number(res.headers.get('retry-after') ?? 2);
      this.logger.warn(`Shopify 429, esperando ${retryAfter}s`);
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      return this.request<T>(cfg, path, init);
    }

    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`Shopify ${res.status} en ${path}: ${detail.slice(0, 300)}`);
    }

    return res.json() as Promise<T>;
  }

  async getVariantIndex(cfg: ShopifyConfig) {
    const index = new Map<string, { productId: number; variantId: number; inventoryItemId: number }>();
    let path: string | null = `products.json?limit=250&fields=id,variants`;

    while (path) {
      await this.throttle();
      const res = await fetch(`https://${cfg.store}/admin/api/${API_VERSION}/${path}`, {
        headers: { 'X-Shopify-Access-Token': cfg.token, 'Content-Type': 'application/json' },
      });
      if (!res.ok) throw new Error(`Shopify ${res.status} listando productos`);

      const data: any = await res.json();
      for (const p of data.products ?? []) {
        for (const v of p.variants ?? []) {
          if (v.sku) index.set(v.sku, { productId: p.id, variantId: v.id, inventoryItemId: v.inventory_item_id });
        }
      }

      const link = res.headers.get('link') ?? '';
      const next = link.match(/<[^>]*\/admin\/api\/[^>]*\/([^>]+)>;\s*rel="next"/);
      path = next ? next[1] : null;
    }

    return index;
  }

  async setInventory(cfg: ShopifyConfig, inventoryItemId: number, quantity: number) {
    await this.request(cfg, 'inventory_levels/set.json', {
      method: 'POST',
      body: {
        location_id: Number(cfg.locationId),
        inventory_item_id: inventoryItemId,
        available: Math.max(0, Math.round(quantity)),
      },
    });
  }

  async setProductStatus(cfg: ShopifyConfig, productId: number, status: 'active' | 'draft') {
    await this.request(cfg, `products/${productId}.json`, {
      method: 'PUT',
      body: { product: { id: productId, status } },
    });
  }

  /** Precio de venta de una variante ya creada en Shopify */
  async setVariantPrice(cfg: ShopifyConfig, variantId: number, price: number) {
    await this.request(cfg, `variants/${variantId}.json`, {
      method: 'PUT',
      body: { variant: { id: variantId, price: String(price) } },
    });
  }

  /**
   * Costo de una variante — vive en el Inventory Item, no en la variante.
   * Es lo que Shopify usa para mostrar margen de ganancia en su admin.
   */
  async setInventoryItemCost(cfg: ShopifyConfig, inventoryItemId: number, cost: number) {
    await this.request(cfg, `inventory_items/${inventoryItemId}.json`, {
      method: 'PUT',
      body: { inventory_item: { id: inventoryItemId, cost: String(cost) } },
    });
  }

  /** Fotos de un producto en Shopify (id, posición, src y variantes enlazadas) */
  async getProductImages(cfg: ShopifyConfig, productId: number): Promise<ShopifyImage[]> {
    const data: any = await this.request(cfg, `products/${productId}/images.json?fields=id,position,src,variant_ids`);
    return data.images ?? [];
  }

  /**
   * Shopify descarga la foto desde `src` (el bucket de Supabase es público).
   * Devuelve el id de la foto creada.
   */
  async createProductImage(
    cfg: ShopifyConfig,
    productId: number,
    image: { src: string; position: number; variant_ids: number[]; alt: string },
  ): Promise<number> {
    const data: any = await this.request(cfg, `products/${productId}/images.json`, {
      method: 'POST',
      body: { image },
    });
    return data.image.id;
  }

  async updateProductImage(
    cfg: ShopifyConfig,
    productId: number,
    imageId: number,
    image: { position: number; variant_ids: number[] },
  ) {
    await this.request(cfg, `products/${productId}/images/${imageId}.json`, {
      method: 'PUT',
      body: { image: { id: imageId, ...image } },
    });
  }

  async deleteProductImage(cfg: ShopifyConfig, productId: number, imageId: number) {
    await this.request(cfg, `products/${productId}/images/${imageId}.json`, { method: 'DELETE' });
  }
}

export interface ShopifyImage {
  id: number;
  position: number;
  src: string;
  variant_ids: number[];
}
