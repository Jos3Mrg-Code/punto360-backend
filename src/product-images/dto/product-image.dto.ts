import { IsString, IsOptional, IsUUID, IsIn, IsBoolean, IsArray, ValidateIf } from 'class-validator';

export const ALLOWED_IMAGE_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;

export class UploadProductImageDto {
    /** Imagen en base64 (sin el prefijo data:...). El navegador ya la reduce a ~1200px WebP. */
    @IsString()
    data: string;

    @IsIn(ALLOWED_IMAGE_TYPES as unknown as string[])
    content_type: string;

    @IsOptional()
    @IsUUID()
    attribute_value_id?: string;
}

export class UpdateProductImageDto {
    /** null quita la asociacion (la foto pasa a ser general) */
    @IsOptional()
    @ValidateIf((_, v) => v !== null)
    @IsUUID()
    attribute_value_id?: string | null;

    @IsOptional()
    @IsBoolean()
    is_cover?: boolean;
}

export class ReorderProductImagesDto {
    @IsArray()
    @IsUUID('all', { each: true })
    ids: string[];
}
