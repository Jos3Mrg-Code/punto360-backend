import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import type { ActiveUserData } from '../auth/interfaces/active-user-data.interface';
import { StorageService } from './storage.service';
import { ReorderProductImagesDto, UpdateProductImageDto, UploadProductImageDto } from './dto/product-image.dto';

const MAX_IMAGES_PER_PRODUCT = 15;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const EXT: Record<string, string> = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };

@Injectable()
export class ProductImagesService {
    constructor(private prisma: PrismaService, private storage: StorageService) { }

    private orderBy = [{ is_cover: 'desc' as const }, { position: 'asc' as const }, { created_at: 'asc' as const }];

    private async assertProduct(productId: string, user: ActiveUserData) {
        const product = await this.prisma.products.findFirst({
            where: { id: productId, company_id: user.companyId },
            select: { id: true },
        });
        if (!product) throw new NotFoundException('Producto no encontrado');
    }

    private async assertImage(productId: string, imageId: string, user: ActiveUserData) {
        const image = await this.prisma.product_images.findFirst({
            where: { id: imageId, product_id: productId, company_id: user.companyId },
        });
        if (!image) throw new NotFoundException('Imagen no encontrada');
        return image;
    }

    /** El valor (color) tiene que ser de un atributo de este mismo producto */
    private async assertAttributeValue(productId: string, valueId: string) {
        const value = await this.prisma.attribute_values.findFirst({
            where: { id: valueId, attribute: { product_id: productId } },
            select: { id: true },
        });
        if (!value) throw new BadRequestException('El valor de atributo no pertenece a este producto');
    }

    async list(productId: string, user: ActiveUserData) {
        await this.assertProduct(productId, user);
        return this.prisma.product_images.findMany({ where: { product_id: productId }, orderBy: this.orderBy });
    }

    async upload(productId: string, dto: UploadProductImageDto, user: ActiveUserData) {
        await this.assertProduct(productId, user);
        if (dto.attribute_value_id) await this.assertAttributeValue(productId, dto.attribute_value_id);

        const existing = await this.prisma.product_images.findMany({
            where: { product_id: productId },
            select: { position: true },
        });
        if (existing.length >= MAX_IMAGES_PER_PRODUCT) {
            throw new BadRequestException(`Maximo ${MAX_IMAGES_PER_PRODUCT} fotos por producto`);
        }

        const buffer = Buffer.from(dto.data.replace(/^data:[^,]+,/, ''), 'base64');
        if (!buffer.length) throw new BadRequestException('Imagen vacia');
        if (buffer.length > MAX_IMAGE_BYTES) throw new BadRequestException('La imagen supera 2 MB');

        const path = `${user.companyId}/${productId}/${randomUUID()}.${EXT[dto.content_type]}`;
        const url = await this.storage.upload(path, buffer, dto.content_type);

        try {
            return await this.prisma.product_images.create({
                data: {
                    company_id: user.companyId,
                    product_id: productId,
                    attribute_value_id: dto.attribute_value_id ?? null,
                    storage_path: path,
                    url,
                    position: existing.reduce((m, i) => Math.max(m, i.position), -1) + 1,
                    is_cover: existing.length === 0,
                },
            });
        } catch (e) {
            await this.storage.remove([path]);
            throw e;
        }
    }

    async update(productId: string, imageId: string, dto: UpdateProductImageDto, user: ActiveUserData) {
        await this.assertImage(productId, imageId, user);
        if (dto.attribute_value_id) await this.assertAttributeValue(productId, dto.attribute_value_id);

        return this.prisma.$transaction(async (tx) => {
            // Solo puede haber una portada por producto
            if (dto.is_cover) {
                await tx.product_images.updateMany({ where: { product_id: productId }, data: { is_cover: false } });
            }
            return tx.product_images.update({
                where: { id: imageId },
                data: {
                    ...(dto.attribute_value_id !== undefined ? { attribute_value_id: dto.attribute_value_id } : {}),
                    ...(dto.is_cover ? { is_cover: true } : {}),
                },
            });
        });
    }

    async reorder(productId: string, dto: ReorderProductImagesDto, user: ActiveUserData) {
        await this.assertProduct(productId, user);
        const images = await this.prisma.product_images.findMany({ where: { product_id: productId }, select: { id: true } });
        const known = new Set(images.map(i => i.id));
        if (dto.ids.some(id => !known.has(id))) throw new BadRequestException('Hay imagenes que no son de este producto');

        await this.prisma.$transaction(
            dto.ids.map((id, index) => this.prisma.product_images.update({ where: { id }, data: { position: index } })),
        );
        return this.list(productId, user);
    }

    async remove(productId: string, imageId: string, user: ActiveUserData) {
        const image = await this.assertImage(productId, imageId, user);
        await this.prisma.product_images.delete({ where: { id: imageId } });

        // Si se borro la portada, la siguiente en orden pasa a serlo
        if (image.is_cover) {
            const next = await this.prisma.product_images.findFirst({
                where: { product_id: productId },
                orderBy: [{ position: 'asc' }, { created_at: 'asc' }],
            });
            if (next) await this.prisma.product_images.update({ where: { id: next.id }, data: { is_cover: true } });
        }

        await this.storage.remove([image.storage_path]);
        return { ok: true };
    }
}
