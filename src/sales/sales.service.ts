import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateSaleDto, HoldSaleDto, CompleteSaleDto, SalePaymentDto } from './dto/create-sale.dto';
import type { ActiveUserData } from '../auth/interfaces/active-user-data.interface';
import { STORE_CREDIT, useStoreCredit, addStoreCredit } from '../customers/customer-credit';

const SPLITTABLE_METHODS = ['CASH', 'CARD', 'TRANSFER', STORE_CREDIT];

@Injectable()
export class SalesService {
    constructor(private prisma: PrismaService) {}

    /**
     * Resuelve cómo se pagó la venta: un solo método (lo normal) o un pago
     * mixto (varios métodos que deben sumar el total). CREDIT no se mezcla
     * — una venta a crédito compromete el total completo con el cliente,
     * eso es lo que usa el cálculo de saldo de cartera. STORE_CREDIT (saldo a
     * favor del cliente) sí se mezcla: lo que no cubra el saldo se paga aparte.
     */
    private resolvePayments(dto: { paymentMethod: string; total: number; payments?: SalePaymentDto[] }) {
        if (dto.payments && dto.payments.length > 0) {
            if (dto.payments.some(p => !SPLITTABLE_METHODS.includes(p.method))) {
                throw new BadRequestException(`Un pago mixto solo admite ${SPLITTABLE_METHODS.join(', ')}.`);
            }
            if (dto.payments.some(p => p.amount < 0)) {
                throw new BadRequestException('Los valores de un pago mixto no pueden ser negativos.');
            }
            const sum = dto.payments.reduce((s, p) => s + p.amount, 0);
            if (Math.abs(sum - dto.total) > 0.5) {
                throw new BadRequestException(`La suma de los pagos (${sum}) no coincide con el total (${dto.total}).`);
            }
            return {
                label: 'MIXED',
                isCredit: false,
                rows: dto.payments.filter(p => p.amount > 0).map(p => ({ method: p.method, amount: p.amount })),
            };
        }

        return {
            label: dto.paymentMethod,
            isCredit: dto.paymentMethod === 'CREDIT',
            rows: [{ method: dto.paymentMethod, amount: dto.total }],
        };
    }

    /**
     * Reserva el siguiente consecutivo de factura de la empresa.
     * El UPDATE toma un lock sobre la fila de companies, así que dos cajeros
     * vendiendo al mismo tiempo se serializan y nunca reciben el mismo número.
     * Solo se llama al cobrar: una factura pausada que se descarta no gasta consecutivo.
     */
    /**
     * Si la venta se paga (toda o en parte) con saldo a favor, lo descuenta del
     * cliente dentro de la misma transaccion. No pasa por caja: ese dinero ya
     * habia entrado cuando se hizo la venta original.
     */
    private async chargeStoreCredit(
        tx: any,
        rows: { method: string; amount: number }[],
        customerId: string | undefined,
        sale: { id: string; sale_number: number | null },
        user: ActiveUserData,
        branchId: string,
    ) {
        const amount = rows.filter(r => r.method === STORE_CREDIT).reduce((s, r) => s + r.amount, 0);
        if (amount <= 0) return;
        if (!customerId) throw new BadRequestException('Para pagar con saldo a favor hay que seleccionar el cliente.');
        await useStoreCredit(tx, {
            customerId,
            companyId: user.companyId,
            branchId,
            userId: user.sub,
            amount,
            reason: `Pago factura #${sale.sale_number ?? ''}`.trim(),
            referenceId: sale.id,
            referenceType: 'SALE',
        });
    }

    private async nextSaleNumber(tx: any, companyId: string): Promise<number> {
        const rows = await tx.$queryRaw<{ last_sale_number: number }[]>`
            UPDATE companies
            SET last_sale_number = last_sale_number + 1
            WHERE id = ${companyId}::uuid
            RETURNING last_sale_number
        `;
        return Number(rows[0].last_sale_number);
    }

    async createSale(dto: CreateSaleDto, user: ActiveUserData) {
        if (!user.branchIds || user.branchIds.length === 0) {
            throw new BadRequestException("El usuario no tiene una sucursal asignada.");
        }
        
        const branchId = user.branchIds[0];

        const { label: paymentLabel, isCredit, rows: paymentRows } = this.resolvePayments(dto);
        if (isCredit && !dto.customerId) {
            throw new BadRequestException('Una venta a crédito requiere un cliente asociado.');
        }

        // Pre-fetch all products outside transaction to reduce sequential queries
        const productIds = [...new Set(dto.items.map(i => i.productId))];
        const products = await this.prisma.products.findMany({
            where: { id: { in: productIds } },
            select: { id: true, is_consignment: true },
        });
        const productMap = new Map(products.map(p => [p.id, p]));

        return this.prisma.$transaction(async (tx) => {
            // 1. Crear el Ticket de Venta
            const saleNumber = await this.nextSaleNumber(tx, user.companyId);

            const sale = await tx.sales.create({
                data: {
                    company_id: user.companyId,
                    branch_id: branchId,
                    user_id: user.sub,
                    customer_id: dto.customerId || null,
                    sale_number: saleNumber,
                    total: dto.total,
                    payment_method: paymentLabel,
                    status: 'PAID',
                    is_credit: isCredit,
                    sale_type: dto.saleType || 'WHOLESALE',
                    paid_at: new Date(),
                }
            });

            await tx.sale_payments.createMany({
                data: paymentRows.map(p => ({ sale_id: sale.id, method: p.method, amount: p.amount })),
            });
            await this.chargeStoreCredit(tx, paymentRows, dto.customerId, sale, user, branchId);

            // 2. Procesar cada item, registrar en sale_items y descontar stock
            for (const item of dto.items) {
                const product = productMap.get(item.productId);

                await tx.sale_items.create({
                    data: {
                        sale_id: sale.id,
                        product_id: item.productId,
                        variant_id: item.variantId || null,
                        quantity: item.quantity,
                        price: item.price,
                        subtotal: item.quantity * item.price
                    }
                });

                if (product?.is_consignment) continue;

                if (item.variantId) {
                    const varStock = await tx.variant_stock.findUnique({
                        where: { variant_id_branch_id: { variant_id: item.variantId, branch_id: branchId } }
                    });
                    if (!varStock || varStock.quantity.toNumber() < item.quantity) {
                        throw new BadRequestException(`Inventario insuficiente para la variante seleccionada`);
                    }
                    await tx.variant_stock.update({
                        where: { id: varStock.id },
                        data: { quantity: varStock.quantity.toNumber() - item.quantity, updated_at: new Date() }
                    });
                } else {
                    const currentStock = await tx.stock.findFirst({
                        where: { product_id: item.productId, branch_id: branchId }
                    });
                    if (!currentStock || currentStock.quantity.toNumber() < item.quantity) {
                        throw new BadRequestException(`Inventario insuficiente para procesar la venta (Producto ID: ${item.productId})`);
                    }
                    await tx.stock.update({
                        where: { id: currentStock.id },
                        data: { quantity: currentStock.quantity.toNumber() - item.quantity }
                    });
                }

                await tx.inventory_movements.create({
                    data: {
                        product_id: item.productId,
                        branch_id: branchId,
                        type: 'OUT_SALE',
                        quantity: item.quantity,
                        reason: 'Venta Caja POS',
                        reference_id: sale.id
                    }
                });
            }

            return sale;
        }, { timeout: 30000 });
    }

    async getSalesStats(user: ActiveUserData) {
        if (!user.branchIds || user.branchIds.length === 0) {
            throw new BadRequestException("El usuario no tiene una sucursal asignada.");
        }

        const now = new Date();
        // Colombia = UTC-5: midnight Colombia = 05:00 UTC
        const bogotaMs = now.getTime() - 5 * 60 * 60 * 1000;
        const bogota = new Date(bogotaMs);
        const todayStart = new Date(Date.UTC(bogota.getUTCFullYear(), bogota.getUTCMonth(), bogota.getUTCDate(), 5, 0, 0, 0));
        const monthStart = new Date(Date.UTC(bogota.getUTCFullYear(), bogota.getUTCMonth(), 1, 5, 0, 0, 0));

        const baseWhere = {
            company_id: user.companyId,
            branch_id: { in: user.branchIds },
            status: 'PAID'
        };

        const [todaySales, cashPaymentsToday, monthSales, recentSales, lowStock, totalProducts] = await Promise.all([
            this.prisma.sales.findMany({
                where: { ...baseWhere, created_at: { gte: todayStart } },
                select: { total: true, payment_method: true }
            }),
            this.prisma.sale_payments.aggregate({
                _sum: { amount: true },
                where: { method: 'CASH', sales: { ...baseWhere, created_at: { gte: todayStart } } }
            }),
            this.prisma.sales.findMany({
                where: { ...baseWhere, created_at: { gte: monthStart } },
                select: { total: true }
            }),
            this.prisma.sales.findMany({
                where: {
                    company_id: user.companyId,
                    branch_id: { in: user.branchIds }
                },
                select: {
                    id: true,
                    total: true,
                    payment_method: true,
                    status: true,
                    created_at: true,
                    customer_id: true,
                    sale_items: {
                        include: { products: { select: { name: true } } }
                    },
                    branches: { select: { name: true } }
                },
                orderBy: { created_at: 'desc' },
                take: 8
            }),
            this.prisma.stock.count({
                where: { branch_id: { in: user.branchIds }, quantity: { lt: 5 } }
            }),
            this.prisma.products.count({
                where: { company_id: user.companyId, is_active: true }
            }),
        ]);

        const totalHoy = todaySales.reduce((sum, s) => sum + Number(s.total), 0);
        const efectivoHoy = Number(cashPaymentsToday._sum.amount ?? 0);
        const totalMes = monthSales.reduce((sum, s) => sum + Number(s.total), 0);

        return {
            totalHoy,
            efectivoHoy,
            ticketsHoy: todaySales.length,
            totalMes,
            lowStock,
            totalProducts,
            recentSales,
        };
    }

    async getSalesHistory(startDate: string, endDate: string, user: ActiveUserData, saleType?: string) {
        if (!user.branchIds || user.branchIds.length === 0) {
            throw new BadRequestException("El usuario no tiene sucursales asignadas.");
        }

        const whereClause: any = {
            company_id: user.companyId,
            branch_id: { in: user.branchIds },
        };

        if (saleType && (saleType === 'WHOLESALE' || saleType === 'RETAIL')) {
            whereClause.sale_type = saleType;
        }

        if (startDate && endDate) {
            const start = new Date(startDate);
            start.setUTCHours(5, 0, 0, 0);
            const end = new Date(endDate);
            end.setUTCDate(end.getUTCDate() + 1);
            end.setUTCHours(4, 59, 59, 999);
            whereClause.created_at = { gte: start, lte: end };
        } else {
            const start = new Date();
            start.setUTCDate(start.getUTCDate() - 7);
            start.setUTCHours(5, 0, 0, 0);
            whereClause.created_at = { gte: start };
        }

        return this.prisma.sales.findMany({
            where: whereClause,
            include: {
                // address y phone alimentan el encabezado al reimprimir la factura
                branches: { select: { name: true, address: true, phone: true } },
                users: { select: { name: true } },
                customers: { select: { name: true } },
                sale_payments: { select: { method: true, amount: true } },
                sale_items: {
                    include: {
                        products: {
                            select: { name: true, sku: true, unit_type: true, categories: { select: { id: true, name: true } } }
                        },
                        // Sin las variantes, una factura reimpresa perdería talla y color
                        variants: {
                            select: {
                                sku: true,
                                values: {
                                    select: {
                                        attribute_value: {
                                            select: { value: true, attribute: { select: { name: true } } }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            },
            orderBy: { created_at: 'desc' }
        });
    }

    async holdSale(dto: HoldSaleDto, user: ActiveUserData) {
        if (!user.branchIds || user.branchIds.length === 0) {
            throw new BadRequestException("El usuario no tiene una sucursal asignada.");
        }
        const branchId = user.branchIds[0];

        return this.prisma.$transaction(async (tx) => {
            const sale = await tx.sales.create({
                data: {
                    company_id: user.companyId,
                    branch_id: branchId,
                    user_id: user.sub,
                    total: dto.total,
                    payment_method: 'PENDING',
                    status: 'PENDING',
                    is_credit: false,
                }
            });

            await tx.sale_items.createMany({
                data: dto.items.map(item => ({
                    sale_id: sale.id,
                    product_id: item.productId,
                    variant_id: item.variantId || null,
                    quantity: item.quantity,
                    price: item.price,
                    subtotal: item.quantity * item.price,
                }))
            });

            return sale;
        });
    }

    async getPendingSales(user: ActiveUserData) {
        if (!user.branchIds || user.branchIds.length === 0) return [];

        return this.prisma.sales.findMany({
            where: {
                company_id: user.companyId,
                branch_id: { in: user.branchIds },
                status: 'PENDING',
            },
            include: {
                sale_items: {
                    include: {
                        products: { select: { name: true, sku: true } },
                        variants: {
                            include: {
                                values: {
                                    include: {
                                        attribute_value: { include: { attribute: true } },
                                    },
                                },
                            },
                        },
                    }
                }
            },
            orderBy: { created_at: 'desc' }
        });
    }

    async completePendingSale(saleId: string, dto: CompleteSaleDto, user: ActiveUserData) {
        if (!user.branchIds || user.branchIds.length === 0) {
            throw new BadRequestException("El usuario no tiene una sucursal asignada.");
        }
        const branchId = user.branchIds[0];

        return this.prisma.$transaction(async (tx) => {
            const sale = await tx.sales.findFirst({
                where: { id: saleId, company_id: user.companyId, status: 'PENDING' },
                include: { sale_items: true }
            });

            if (!sale) throw new NotFoundException('Factura pendiente no encontrada.');

            const { label: paymentLabel, isCredit, rows: paymentRows } = this.resolvePayments({
                paymentMethod: dto.paymentMethod,
                total: Number(sale.total),
                payments: dto.payments,
            });
            if (isCredit && !dto.customerId) {
                throw new BadRequestException('Una venta a crédito requiere un cliente asociado.');
            }

            for (const item of sale.sale_items) {
                const currentStock = await tx.stock.findFirst({
                    where: { product_id: item.product_id, branch_id: branchId }
                });

                if (!currentStock || currentStock.quantity.toNumber() < Number(item.quantity)) {
                    throw new BadRequestException(`Inventario insuficiente para completar la venta.`);
                }

                await tx.stock.update({
                    where: { id: currentStock.id },
                    data: { quantity: currentStock.quantity.toNumber() - Number(item.quantity) }
                });

                await tx.inventory_movements.create({
                    data: {
                        product_id: item.product_id,
                        branch_id: branchId,
                        type: 'OUT_SALE',
                        quantity: item.quantity,
                        reason: 'Venta Caja POS',
                        reference_id: sale.id
                    }
                });
            }

            // El consecutivo se asigna al cobrar, no al pausar la factura
            const saleNumber = sale.sale_number ?? await this.nextSaleNumber(tx, user.companyId);

            await tx.sale_payments.createMany({
                data: paymentRows.map(p => ({ sale_id: sale.id, method: p.method, amount: p.amount })),
            });
            await this.chargeStoreCredit(tx, paymentRows, dto.customerId, { id: sale.id, sale_number: saleNumber }, user, branchId);

            return tx.sales.update({
                where: { id: saleId },
                data: {
                    status: 'PAID',
                    payment_method: paymentLabel,
                    customer_id: dto.customerId || null,
                    sale_number: saleNumber,
                    is_credit: isCredit,
                    paid_at: new Date(),
                }
            });
        });
    }

    async discardPendingSale(saleId: string, user: ActiveUserData) {
        const sale = await this.prisma.sales.findFirst({
            where: { id: saleId, company_id: user.companyId, status: 'PENDING' }
        });
        if (!sale) throw new NotFoundException('Factura pendiente no encontrada.');
        await this.prisma.sales.delete({ where: { id: saleId } });
        return { message: 'Factura descartada.' };
    }

    async cancelSale(saleId: string, user: ActiveUserData) {
        if (!user.branchIds || user.branchIds.length === 0) {
            throw new BadRequestException("El usuario no tiene una sucursal asignada.");
        }
        const branchId = user.branchIds[0];

        return this.prisma.$transaction(async (tx) => {
            const sale = await tx.sales.findFirst({
                where: { id: saleId, company_id: user.companyId, branch_id: branchId },
                include: { sale_items: true }
            });

            if (!sale) {
                throw new BadRequestException("Venta no encontrada.");
            }

            if (sale.status === 'CANCELLED') {
                throw new BadRequestException("La venta ya se encuentra anulada.");
            }

            // 1. Marcar como CANCELLED
            await tx.sales.update({
                where: { id: saleId },
                data: { status: 'CANCELLED' }
            });

            // 2. Devolver items al Stock
            for (const item of sale.sale_items) {
                const qty = item.quantity ? item.quantity.toNumber() : 0;

                if (item.variant_id) {
                    const varStock = await tx.variant_stock.findUnique({
                        where: { variant_id_branch_id: { variant_id: item.variant_id, branch_id: branchId } }
                    });
                    if (varStock) {
                        await tx.variant_stock.update({
                            where: { id: varStock.id },
                            data: { quantity: varStock.quantity.toNumber() + qty, updated_at: new Date() }
                        });
                    }
                } else {
                    const currentStock = await tx.stock.findFirst({
                        where: { product_id: item.product_id, branch_id: branchId }
                    });
                    if (currentStock) {
                        await tx.stock.update({
                            where: { id: currentStock.id },
                            data: { quantity: currentStock.quantity.toNumber() + qty }
                        });
                    }
                }

                // Registrar devolución
                await tx.inventory_movements.create({
                    data: {
                        product_id: item.product_id,
                        branch_id: branchId,
                        type: 'IN_CANCEL',
                        quantity: item.quantity,
                        reason: 'Anulación de Venta',
                        reference_id: sale.id
                    }
                });
            }

            // 3. Si se pago con saldo a favor, se le devuelve al cliente
            const used = await tx.customer_credits.findMany({
                where: { reference_type: 'SALE', reference_id: sale.id, type: 'DEBIT' },
                select: { customer_id: true, amount: true },
            });
            for (const u of used) {
                await addStoreCredit(tx, {
                    customerId: u.customer_id,
                    companyId: user.companyId,
                    branchId,
                    userId: user.sub,
                    amount: Number(u.amount),
                    reason: `Anulación factura #${sale.sale_number ?? ''}`.trim(),
                    referenceId: sale.id,
                    referenceType: 'SALE_CANCEL',
                });
            }

            return { message: "Venta anulada correctamente" };
        });
    }
}
