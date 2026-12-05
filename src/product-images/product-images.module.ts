import { Module } from '@nestjs/common';
import { ProductImagesController } from './product-images.controller';
import { ProductImagesService } from './product-images.service';
import { StorageService } from './storage.service';

@Module({
    controllers: [ProductImagesController],
    providers: [ProductImagesService, StorageService],
    exports: [StorageService],
})
export class ProductImagesModule { }
