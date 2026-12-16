import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { SuppliesService } from './supplies.service';
import { CreateSupplyDto, CreateSupplyPurchaseDto, UpdateSupplyDto } from './dto/supplies.dto';
import { ActiveUser } from '../auth/decorators/active-user.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import type { ActiveUserData } from '../auth/interfaces/active-user-data.interface';

@Controller('supplies')
export class SuppliesController {
    constructor(private readonly suppliesService: SuppliesService) {}

    @Get()
    list(@ActiveUser() user: ActiveUserData) {
        return this.suppliesService.list(user);
    }

    @Get('summary')
    summary(@Query('year') year: string, @Query('month') month: string, @ActiveUser() user: ActiveUserData) {
        return this.suppliesService.summary(Number(year), Number(month), user);
    }

    @Get('purchases')
    purchases(@Query('year') year: string, @Query('month') month: string, @ActiveUser() user: ActiveUserData) {
        return this.suppliesService.purchases(Number(year), Number(month), user);
    }

    @Post()
    @Permissions('cash.manage')
    create(@Body() dto: CreateSupplyDto, @ActiveUser() user: ActiveUserData) {
        return this.suppliesService.create(dto, user);
    }

    @Patch(':id')
    @Permissions('cash.manage')
    update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateSupplyDto, @ActiveUser() user: ActiveUserData) {
        return this.suppliesService.update(id, dto, user);
    }

    @Post('purchases')
    @Permissions('cash.manage')
    registerPurchase(@Body() dto: CreateSupplyPurchaseDto, @ActiveUser() user: ActiveUserData) {
        return this.suppliesService.registerPurchase(dto, user);
    }

    @Post('purchases/:id/cancel')
    @Permissions('cash.manage')
    cancelPurchase(@Param('id', ParseUUIDPipe) id: string, @ActiveUser() user: ActiveUserData) {
        return this.suppliesService.cancelPurchase(id, user);
    }
}
