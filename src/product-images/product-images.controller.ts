import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ActiveUser } from '../auth/decorators/active-user.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import type { ActiveUserData } from '../auth/interfaces/active-user-data.interface';
import { ProductImagesService } from './product-images.service';
import { ReorderProductImagesDto, UpdateProductImageDto, UploadProductImageDto } from './dto/product-image.dto';

/** Fotos de producto. Ver las fotos es libre; subir, cambiar o borrar requiere manejar inventario. */
@Controller('products/:id/images')
export class ProductImagesController {
    constructor(private readonly service: ProductImagesService) { }

    @Get()
    list(@Param('id', ParseUUIDPipe) id: string, @ActiveUser() user: ActiveUserData) {
        return this.service.list(id, user);
    }

    @Post()
    @Permissions('inventory.manage')
    upload(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UploadProductImageDto, @ActiveUser() user: ActiveUserData) {
        return this.service.upload(id, dto, user);
    }

    @Patch('reorder')
    @Permissions('inventory.manage')
    reorder(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReorderProductImagesDto, @ActiveUser() user: ActiveUserData) {
        return this.service.reorder(id, dto, user);
    }

    @Patch(':imageId')
    @Permissions('inventory.manage')
    update(
        @Param('id', ParseUUIDPipe) id: string,
        @Param('imageId', ParseUUIDPipe) imageId: string,
        @Body() dto: UpdateProductImageDto,
        @ActiveUser() user: ActiveUserData,
    ) {
        return this.service.update(id, imageId, dto, user);
    }

    @Delete(':imageId')
    @Permissions('inventory.manage')
    remove(
        @Param('id', ParseUUIDPipe) id: string,
        @Param('imageId', ParseUUIDPipe) imageId: string,
        @ActiveUser() user: ActiveUserData,
    ) {
        return this.service.remove(id, imageId, user);
    }
}
