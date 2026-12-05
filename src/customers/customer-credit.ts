import { BadRequestException, NotFoundException } from '@nestjs/common';

/**
 * Saldo a favor del cliente: un ledger (customer_credits) donde CREDIT suma
 * (el cliente deja el valor de una devolucion en la tienda) y DEBIT resta
 * (lo usa para pagar una venta). El saldo es la suma de los movimientos.
 *
 * Todas las funciones reciben el cliente de transaccion (tx) para que el
 * movimiento de saldo quede en la misma transaccion que la venta o el cambio.
 */

export const STORE_CREDIT = 'STORE_CREDIT';

export async function storeCreditBalance(tx: any, customerId: string): Promise<number> {
    const rows: { type: string; amount: any }[] = await tx.customer_credits.findMany({
        where: { customer_id: customerId },
        select: { type: true, amount: true },
    });
    return rows.reduce((sum, r) => sum + (r.type === 'CREDIT' ? Number(r.amount) : -Number(r.amount)), 0);
}

/**
 * Bloquea la fila del cliente hasta el fin de la transaccion: dos cajas que
 * usan el saldo del mismo cliente a la vez se serializan y no lo gastan dos veces.
 */
async function lockCustomer(tx: any, customerId: string, companyId: string) {
    const rows: { id: string; name: string }[] = await tx.$queryRaw`
        SELECT id, name FROM customers
        WHERE id = ${customerId}::uuid AND company_id = ${companyId}::uuid
        FOR UPDATE
    `;
    if (!rows.length) throw new NotFoundException('Cliente no encontrado');
    return rows[0];
}

interface Movement {
    customerId: string;
    companyId: string;
    branchId?: string | null;
    userId?: string | null;
    amount: number;
    reason: string;
    referenceId?: string | null;
    referenceType: 'EXCHANGE' | 'SALE' | 'SALE_CANCEL' | 'MANUAL';
}

export async function addStoreCredit(tx: any, m: Movement) {
    await lockCustomer(tx, m.customerId, m.companyId);
    return tx.customer_credits.create({
        data: {
            company_id: m.companyId,
            customer_id: m.customerId,
            branch_id: m.branchId ?? null,
            user_id: m.userId ?? null,
            type: 'CREDIT',
            amount: m.amount,
            reason: m.reason,
            reference_id: m.referenceId ?? null,
            reference_type: m.referenceType,
        },
    });
}

/** Descuenta saldo a favor; falla si el cliente no tiene suficiente. */
export async function useStoreCredit(tx: any, m: Movement) {
    const customer = await lockCustomer(tx, m.customerId, m.companyId);
    const balance = await storeCreditBalance(tx, m.customerId);
    if (m.amount > balance + 0.5) {
        throw new BadRequestException(
            `${customer.name} tiene ${Math.round(balance).toLocaleString('es-CO')} de saldo a favor; no alcanza para ${Math.round(m.amount).toLocaleString('es-CO')}.`,
        );
    }
    return tx.customer_credits.create({
        data: {
            company_id: m.companyId,
            customer_id: m.customerId,
            branch_id: m.branchId ?? null,
            user_id: m.userId ?? null,
            type: 'DEBIT',
            amount: m.amount,
            reason: m.reason,
            reference_id: m.referenceId ?? null,
            reference_type: m.referenceType,
        },
    });
}
