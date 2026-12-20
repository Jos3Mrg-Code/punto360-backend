import { ShopifySyncService } from './shopify-sync.service';

/**
 * Sincronización de fotos con Shopify, con Prisma y el cliente de Shopify simulados.
 * Producto con 3 variantes: fucsia/37, fucsia/38 y negro/37.
 */
const UUID = (n: number) => `0000000${n}-aaaa-bbbb-cccc-000000000000`;
const FUCSIA = 'val-fucsia';
const NEGRO = 'val-negro';

const product = {
  id: 'prod-1',
  name: 'Plana h',
  has_variants: true,
  variants: [
    { sku: 'F37', valueIds: [FUCSIA, 'val-37'] },
    { sku: 'F38', valueIds: [FUCSIA, 'val-38'] },
    { sku: 'N37', valueIds: [NEGRO, 'val-37'] },
  ],
};
const variantIds = new Map([['F37', 101], ['F38', 102], ['N37', 103]]);

function setup(local: any[], remote: any[]) {
  const updates: any[] = [];
  const prisma: any = {
    product_images: {
      findMany: jest.fn().mockResolvedValue(local),
      update: jest.fn().mockImplementation(({ where, data }) => {
        updates.push({ id: where.id, ...data });
        return Promise.resolve();
      }),
    },
  };
  let nextId = 900;
  const client: any = {
    getProductImages: jest.fn().mockResolvedValue(remote),
    createProductImage: jest.fn().mockImplementation(() => Promise.resolve(nextId++)),
    updateProductImage: jest.fn().mockResolvedValue(undefined),
    deleteProductImage: jest.fn().mockResolvedValue(undefined),
  };
  const service = new ShopifySyncService(prisma, client);
  const run = () => (service as any).syncImages({}, product, 555, variantIds);
  return { client, updates, run };
}

const img = (id: string, n: number, extra: any = {}) => ({
  id,
  url: `https://x.supabase.co/storage/v1/object/public/product-images/c/p/${UUID(n)}.jpg`,
  attribute_value_id: null,
  shopify_image_id: null,
  ...extra,
});

describe('ShopifySyncService.syncImages', () => {
  it('sube todas las fotos y enlaza la primera de cada color a sus variantes', async () => {
    const { client, updates, run } = setup(
      [
        img('cover', 1),
        img('f1', 2, { attribute_value_id: FUCSIA }),
        img('f2', 3, { attribute_value_id: FUCSIA }),
        img('n1', 4, { attribute_value_id: NEGRO }),
      ],
      [],
    );
    await run();

    const calls = client.createProductImage.mock.calls.map((c: any[]) => c[2]);
    expect(calls.map((c: any) => [c.position, c.variant_ids])).toEqual([
      [1, []],
      [2, [101, 102]],
      [3, []], // segunda foto fucsia: la variante ya tiene foto
      [4, [103]],
    ]);
    expect(updates.map((u) => [u.id, u.shopify_image_id])).toEqual([
      ['cover', '900'], ['f1', '901'], ['f2', '902'], ['n1', '903'],
    ]);
  });

  it('no vuelve a subir ni actualiza fotos que ya están iguales', async () => {
    const { client, run } = setup(
      [img('cover', 1, { shopify_image_id: '10' }), img('n1', 4, { attribute_value_id: NEGRO, shopify_image_id: '11' })],
      [
        { id: 10, position: 1, src: `https://cdn.shopify.com/s/files/1/files/${UUID(1)}.jpg?v=1`, variant_ids: [] },
        { id: 11, position: 2, src: `https://cdn.shopify.com/s/files/1/files/${UUID(4)}.jpg?v=1`, variant_ids: [103] },
      ],
    );
    await run();
    expect(client.createProductImage).not.toHaveBeenCalled();
    expect(client.updateProductImage).not.toHaveBeenCalled();
    expect(client.deleteProductImage).not.toHaveBeenCalled();
  });

  it('borra solo las fotos propias quitadas, nunca las subidas a mano en Shopify', async () => {
    const { client, run } = setup(
      [img('cover', 1, { shopify_image_id: '10' })],
      [
        { id: 10, position: 1, src: `https://cdn.shopify.com/s/files/1/files/${UUID(1)}.jpg?v=1`, variant_ids: [] },
        { id: 12, position: 2, src: `https://cdn.shopify.com/s/files/1/files/${UUID(7)}_a1b2.jpg?v=1`, variant_ids: [] },
        { id: 13, position: 3, src: 'https://cdn.shopify.com/s/files/1/files/IMG_1234.jpg?v=1', variant_ids: [] },
      ],
    );
    await run();
    expect(client.deleteProductImage.mock.calls.map((c: any[]) => c[2])).toEqual([12]);
  });

  it('actualiza cuando cambia el color asignado o el orden', async () => {
    const { client, run } = setup(
      [
        img('n1', 4, { attribute_value_id: NEGRO, shopify_image_id: '11', is_cover: true }),
        img('cover', 1, { shopify_image_id: '10' }),
      ],
      [
        { id: 10, position: 1, src: `https://cdn.shopify.com/s/files/1/files/${UUID(1)}.jpg`, variant_ids: [] },
        { id: 11, position: 2, src: `https://cdn.shopify.com/s/files/1/files/${UUID(4)}.jpg`, variant_ids: [] },
      ],
    );
    await run();
    expect(client.updateProductImage.mock.calls.map((c: any[]) => [c[2], c[3]])).toEqual([
      [11, { position: 1, variant_ids: [103] }],
      [10, { position: 2, variant_ids: [] }],
    ]);
  });
});
