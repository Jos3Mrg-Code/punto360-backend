import { Controller, Post, Get, Patch, Body, HttpCode, HttpStatus } from '@nestjs/common';
import { CompaniesService } from './companies.service';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { UpdateDiscountDto } from './dto/update-discount.dto';
import { Public } from '../auth/decorators/public.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { ActiveUser } from '../auth/decorators/active-user.decorator';
import type { ActiveUserData } from '../auth/interfaces/active-user-data.interface';

@Controller('companies')
export class CompaniesController {
    constructor(private readonly companiesService: CompaniesService) {}

    @Public()
    @Post('onboard')
    @HttpCode(HttpStatus.CREATED)
    async onboardTenant(@Body() createTenantDto: CreateTenantDto) {
        return this.companiesService.registerTenant(createTenantDto);
    }

    @Get('me')
    getMe(@ActiveUser() user: ActiveUserData) {
        return this.companiesService.getMyCompany(user.companyId);
    }

    @Get('receipt-info')
    getReceiptInfo(@ActiveUser() user: ActiveUserData) {
        return this.companiesService.getReceiptInfo(user.companyId, user.branchIds?.[0]);
    }

    @Patch('me')
    updateMe(@ActiveUser() user: ActiveUserData, @Body() dto: any) {
        return this.companiesService.updateMyCompany(user.companyId, dto);
    }

    @Get('discount')
    getDiscount(@ActiveUser() user: ActiveUserData) {
        return this.companiesService.getDiscount(user.companyId);
    }

    // Cambiar el descuento afecta el precio de todo; un cajero solo lo ve, no lo toca.
    @Patch('discount')
    @Permissions('inventory.manage')
    updateDiscount(@ActiveUser() user: ActiveUserData, @Body() dto: UpdateDiscountDto) {
        return this.companiesService.updateDiscount(user.companyId, dto);
    }
}
