import { IsBoolean, IsNumber, Min, Max } from 'class-validator';

export class UpdateDiscountDto {
    @IsBoolean()
    active: boolean;

    @IsNumber()
    @Min(0)
    @Max(100)
    percent: number;
}
