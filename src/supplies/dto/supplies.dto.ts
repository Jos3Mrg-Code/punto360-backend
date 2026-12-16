import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, IsUUID, MaxLength, Min, MinLength } from 'class-validator';

export class CreateSupplyDto {
    @IsString()
    @MinLength(1)
    @MaxLength(80)
    name: string;

    @IsOptional()
    @IsString()
    @MaxLength(30)
    unit?: string;
}

export class UpdateSupplyDto {
    @IsOptional()
    @IsString()
    @MinLength(1)
    @MaxLength(80)
    name?: string;

    @IsOptional()
    @IsString()
    @MaxLength(30)
    unit?: string;

    @IsOptional()
    @IsBoolean()
    isActive?: boolean;
}

export class CreateSupplyPurchaseDto {
    @IsUUID()
    supplyId: string;

    @IsNumber()
    @Min(0.01)
    quantity: number;

    /** Valor total pagado por la compra. */
    @IsNumber()
    @Min(1)
    total: number;

    @IsIn(['CASH', 'CARTERA'])
    paymentSource: 'CASH' | 'CARTERA';

    /** Solo para cartera: de qué subcuenta sale (efectivo o transferencias). */
    @IsOptional()
    @IsIn(['CASH', 'TRANSFER'])
    paymentMethod?: 'CASH' | 'TRANSFER';

    @IsOptional()
    @IsString()
    @MaxLength(200)
    notes?: string;
}
