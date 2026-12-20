import { IsString, IsOptional, IsNumber, Min, IsIn } from 'class-validator';

export class UpdatePaymentDto {
    /** 0 es válido: corrige un pago que se dejó mal registrado como pagado sin haberlo recibido. */
    @IsNumber()
    @Min(0)
    amount: number;

    @IsString()
    method: string;

    @IsOptional()
    @IsIn(['CASH', 'CARTERA'])
    paymentSource?: string;
}
