import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { ActiveUserData } from '../auth/interfaces/active-user-data.interface';
import { CreateSupplyDto, CreateSupplyPurchaseDto, UpdateSupplyDto } from './dto/supplies.dto';

/** Colombia es UTC-5 todo el año: la medianoche local son las 05:00 UTC. */
const TZ_OFFSET_MS = 5 * 60 * 60 * 1000;

/** Rango UTC de un mes local (month 1-12) o de todo el año si no hay mes. */
const localRange = (year: number, month?: number) => {
    const start = new Date(Date.UTC(year, month ? month - 1 : 0, 1) + TZ_OFFSET_MS);
    const end = new Date(Date.UTC(year, month ? month : 12, 1) + TZ_OFFSET_MS);
    return { start, end };
};

/** Mes local (0-11) de una fecha guardada en UTC. */
const localMonth = (d: Date) => new Date(d.getTime() - TZ_OFFSET_MS).getUTCMonth();

const round2 = (n: number) => Math.round(n * 100) / 100;

/** El sufijo "(Transferencia)" es lo que la cartera usa para su subcuenta de transferencias. */
const carteraReason = (base: string, method?: string | null) =>
    method === 'TRANSFER' ? `${base} (Transferencia)` : base;

@Injectable()
export class SuppliesService {
    constructor(private prisma: PrismaService) {}

    private parsePeriod(year: number, month?: number) {
        const now = new Date(Date.now() - TZ_OFFSET_MS);
        const y = Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : now.getUTCFullYear();
        const m = Number.isInteger(month) && month! >= 1 && month! <= 12 ? month! : now.getUTCMonth() + 1;
        return { year: y, month: m };
    }

    private async findSupply(id: string, user: ActiveUserData) {
        const supply = await this.prisma.supplies.findFirst({ where: { id, company_id: user.companyId } });
        if (!supply) throw new NotFoundException('Suministro no encontrado.');
        return supply;
    }

    /** Catálogo de suministros con lo gastado en el mes y el año en curso. */
    async list(user: ActiveUserData) {
        const { year, month } = this.parsePeriod(NaN);
        const { start, end } = localRange(year);
        const [supplies, purchases] = await Promise.all([
            this.prisma.supplies.findMany({
                where: { company_id: user.companyId },
                orderBy: { name: 'asc' },
            }),
            this.prisma.supply_purchases.findMany({
                where: { company_id: user.companyId, status: 'ACTIVE', created_at: { gte: start, lt: end } },
                select: { supply_id: true, total: true, quantity: true, created_at: true },
            }),
        ]);

        const stats = new Map<string, { monthSpent: number; yearSpent: number; yearQuantity: number; lastPurchaseAt: Date | null }>();
        for (const p of purchases) {
            const s = stats.get(p.supply_id) ?? { monthSpent: 0, yearSpent: 0, yearQuantity: 0, lastPurchaseAt: null };
            const total = Number(p.total);
            s.yearSpent += total;
            s.yearQuantity += Number(p.quantity);
            if (p.created_at && localMonth(p.created_at) === month - 1) s.monthSpent += total;
            if (p.created_at && (!s.lastPurchaseAt || p.created_at > s.lastPurchaseAt)) s.lastPurchaseAt = p.created_at;
            stats.set(p.supply_id, s);
        }

        return supplies.map(s => {
            const st = stats.get(s.id);
            return {
                id: s.id,
                name: s.name,
                unit: s.unit,
                lastCost: s.last_cost === null ? null : Number(s.last_cost),
                isActive: s.is_active,
                monthSpent: round2(st?.monthSpent ?? 0),
                yearSpent: round2(st?.yearSpent ?? 0),
                yearQuantity: round2(st?.yearQuantity ?? 0),
                lastPurchaseAt: st?.lastPurchaseAt ?? null,
            };
        });
    }

    async create(dto: CreateSupplyDto, user: ActiveUserData) {
        const name = dto.name.trim();
        const exists = await this.prisma.supplies.findFirst({
            where: { company_id: user.companyId, name: { equals: name, mode: 'insensitive' } },
        });
        if (exists) throw new BadRequestException(`Ya existe el suministro "${exists.name}".`);
        return this.prisma.supplies.create({
            data: { company_id: user.companyId, name, unit: dto.unit?.trim() || null },
        });
    }

    async update(id: string, dto: UpdateSupplyDto, user: ActiveUserData) {
        await this.findSupply(id, user);
        const name = dto.name?.trim();
        if (name) {
            const clash = await this.prisma.supplies.findFirst({
                where: { company_id: user.companyId, id: { not: id }, name: { equals: name, mode: 'insensitive' } },
            });
            if (clash) throw new BadRequestException(`Ya existe el suministro "${clash.name}".`);
        }
        return this.prisma.supplies.update({
            where: { id },
            data: {
                ...(name ? { name } : {}),
                ...(dto.unit !== undefined ? { unit: dto.unit.trim() || null } : {}),
                ...(dto.isActive !== undefined ? { is_active: dto.isActive } : {}),
            },
        });
    }

    /**
     * Registra la compra de un suministro como gasto:
     * - CASH: movimiento EXPENSE en la caja abierta de la sucursal (baja el efectivo esperado del cierre).
     * - CARTERA: movimiento EXPENSE en la cartera, validando el saldo.
     */
    async registerPurchase(dto: CreateSupplyPurchaseDto, user: ActiveUserData) {
        const branchId = user.branchIds?.[0];
        if (!branchId) throw new BadRequestException('Sin sucursal asignada.');
        const supply = await this.findSupply(dto.supplyId, user);
        if (!supply.is_active) throw new BadRequestException(`El suministro "${supply.name}" está desactivado.`);

        const total = round2(dto.total);
        const quantity = round2(dto.quantity);
        const unitCost = round2(total / quantity);
        const qtyLabel = `${quantity}${supply.unit ? ` ${supply.unit}` : ''}`;
        const reason = `Suministro: ${supply.name} (${qtyLabel})`;

        return this.prisma.$transaction(async (tx) => {
            let cashRegisterId: string | null = null;

            if (dto.paymentSource === 'CASH') {
                const session = await tx.cash_registers.findFirst({
                    where: { branch_id: branchId, company_id: user.companyId, status: 'OPEN' },
                    select: { id: true },
                });
                if (!session) throw new BadRequestException('No hay una caja abierta. Abre la caja o paga desde cartera.');
                cashRegisterId = session.id;
            } else {
                // Serializa los gastos de cartera de la empresa para que dos pagos simultáneos no la dejen en negativo.
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'cartera:' + user.companyId}))`;
                const balance = await this.carteraBalance(tx, user.companyId);
                if (total > balance) {
                    throw new BadRequestException(`Saldo insuficiente en cartera. Disponible: $${balance.toFixed(0)}`);
                }
            }

            const purchase = await tx.supply_purchases.create({
                data: {
                    company_id: user.companyId,
                    branch_id: branchId,
                    supply_id: supply.id,
                    user_id: user.sub,
                    quantity,
                    unit_cost: unitCost,
                    total,
                    payment_source: dto.paymentSource,
                    payment_method: dto.paymentSource === 'CARTERA' ? (dto.paymentMethod ?? 'CASH') : null,
                    cash_register_id: cashRegisterId,
                    notes: dto.notes?.trim() || null,
                },
            });

            if (dto.paymentSource === 'CASH') {
                await tx.cash_movements.create({
                    data: { cash_register_id: cashRegisterId, user_id: user.sub, type: 'EXPENSE', amount: total, reason },
                });
            } else {
                await tx.cartera_movements.create({
                    data: {
                        company_id: user.companyId,
                        branch_id: branchId,
                        user_id: user.sub,
                        type: 'EXPENSE',
                        amount: total,
                        reason: carteraReason(reason, dto.paymentMethod),
                        reference_id: purchase.id,
                        reference_type: 'SUPPLY',
                    },
                });
            }

            await tx.supplies.update({ where: { id: supply.id }, data: { last_cost: unitCost } });
            return purchase;
        });
    }

    /** Anula una compra y devuelve el dinero a donde salió (caja abierta o cartera). */
    async cancelPurchase(id: string, user: ActiveUserData) {
        const purchase = await this.prisma.supply_purchases.findFirst({
            where: { id, company_id: user.companyId },
            include: { supplies: { select: { name: true } } },
        });
        if (!purchase) throw new NotFoundException('Compra de suministro no encontrada.');
        if (purchase.status === 'CANCELLED') throw new BadRequestException('Esta compra ya está anulada.');

        const reason = `Anulación suministro: ${purchase.supplies.name}`;

        return this.prisma.$transaction(async (tx) => {
            // Marcar primero, condicionado al estado, evita una doble anulación simultánea.
            const marked = await tx.supply_purchases.updateMany({
                where: { id, status: 'ACTIVE' },
                data: { status: 'CANCELLED' },
            });
            if (marked.count === 0) throw new BadRequestException('Esta compra ya está anulada.');

            if (purchase.payment_source === 'CASH') {
                const session = await tx.cash_registers.findFirst({
                    where: { branch_id: purchase.branch_id ?? undefined, company_id: user.companyId, status: 'OPEN' },
                    select: { id: true },
                });
                if (!session) {
                    throw new BadRequestException('Se pagó desde caja: abre la caja para devolver el dinero y anular la compra.');
                }
                await tx.cash_movements.create({
                    data: { cash_register_id: session.id, user_id: user.sub, type: 'INCOME', amount: purchase.total, reason },
                });
            } else {
                await tx.cartera_movements.create({
                    data: {
                        company_id: user.companyId,
                        branch_id: purchase.branch_id,
                        user_id: user.sub,
                        type: 'INCOME',
                        amount: purchase.total,
                        reason: carteraReason(reason, purchase.payment_method),
                        reference_id: purchase.id,
                        reference_type: 'SUPPLY_CANCEL',
                    },
                });
            }
            return { message: 'Compra anulada' };
        });
    }

    /** Compras del mes, con nombre del suministro y de quien la registró. */
    async purchases(year: number, month: number, user: ActiveUserData) {
        const p = this.parsePeriod(year, month);
        const { start, end } = localRange(p.year, p.month);
        const rows = await this.prisma.supply_purchases.findMany({
            where: { company_id: user.companyId, created_at: { gte: start, lt: end } },
            include: { supplies: { select: { name: true, unit: true } } },
            orderBy: { created_at: 'desc' },
        });
        const userIds = [...new Set(rows.map(r => r.user_id).filter((x): x is string => !!x))];
        const users = userIds.length
            ? await this.prisma.users.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
            : [];
        const names = new Map(users.map(u => [u.id, u.name]));
        return rows.map(r => ({
            id: r.id,
            supplyId: r.supply_id,
            supplyName: r.supplies.name,
            unit: r.supplies.unit,
            quantity: Number(r.quantity),
            unitCost: Number(r.unit_cost),
            total: Number(r.total),
            paymentSource: r.payment_source,
            paymentMethod: r.payment_method,
            notes: r.notes,
            status: r.status,
            createdAt: r.created_at,
            userName: r.user_id ? names.get(r.user_id) ?? null : null,
        }));
    }

    /** Gasto del año mes a mes y por suministro (año y mes elegido). Solo compras activas. */
    async summary(year: number, month: number, user: ActiveUserData) {
        const p = this.parsePeriod(year, month);
        const { start, end } = localRange(p.year);
        const rows = await this.prisma.supply_purchases.findMany({
            where: { company_id: user.companyId, status: 'ACTIVE', created_at: { gte: start, lt: end } },
            select: { supply_id: true, total: true, quantity: true, payment_source: true, created_at: true, supplies: { select: { name: true, unit: true } } },
        });

        const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, total: 0 }));
        const bySupply = new Map<string, { id: string; name: string; unit: string | null; monthTotal: number; monthQuantity: number; yearTotal: number; yearQuantity: number }>();
        const bySource = { CASH: { month: 0, year: 0 }, CARTERA: { month: 0, year: 0 } };

        for (const r of rows) {
            if (!r.created_at) continue;
            const m = localMonth(r.created_at);
            const total = Number(r.total);
            const qty = Number(r.quantity);
            const inMonth = m === p.month - 1;
            months[m].total += total;
            const s = bySupply.get(r.supply_id) ?? { id: r.supply_id, name: r.supplies.name, unit: r.supplies.unit, monthTotal: 0, monthQuantity: 0, yearTotal: 0, yearQuantity: 0 };
            s.yearTotal += total;
            s.yearQuantity += qty;
            if (inMonth) { s.monthTotal += total; s.monthQuantity += qty; }
            bySupply.set(r.supply_id, s);
            const src = r.payment_source === 'CARTERA' ? bySource.CARTERA : bySource.CASH;
            src.year += total;
            if (inMonth) src.month += total;
        }

        const yearTotal = months.reduce((a, m) => a + m.total, 0);
        const monthTotal = months[p.month - 1].total;
        const previousMonthTotal = p.month > 1 ? months[p.month - 2].total : null;
        const monthsWithSpend = months.filter(m => m.total > 0).length;

        return {
            year: p.year,
            month: p.month,
            monthTotal: round2(monthTotal),
            previousMonthTotal: previousMonthTotal === null ? null : round2(previousMonthTotal),
            yearTotal: round2(yearTotal),
            monthlyAverage: round2(monthsWithSpend ? yearTotal / monthsWithSpend : 0),
            bySource: {
                CASH: { month: round2(bySource.CASH.month), year: round2(bySource.CASH.year) },
                CARTERA: { month: round2(bySource.CARTERA.month), year: round2(bySource.CARTERA.year) },
            },
            months: months.map(m => ({ ...m, total: round2(m.total) })),
            supplies: [...bySupply.values()]
                .map(s => ({ ...s, monthTotal: round2(s.monthTotal), monthQuantity: round2(s.monthQuantity), yearTotal: round2(s.yearTotal), yearQuantity: round2(s.yearQuantity) }))
                .sort((a, b) => b.yearTotal - a.yearTotal),
        };
    }

    private async carteraBalance(tx: Prisma.TransactionClient, companyId: string) {
        const grouped = await tx.cartera_movements.groupBy({
            by: ['type'],
            where: { company_id: companyId },
            _sum: { amount: true },
        });
        return grouped.reduce((sum, g) => {
            const v = Number(g._sum.amount ?? 0);
            return g.type === 'INCOME' ? sum + v : sum - v;
        }, 0);
    }
}
