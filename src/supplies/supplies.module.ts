import { Module } from '@nestjs/common';
import { AuthModule } from 'src/auth/auth.module';
import { SuppliesController } from './supplies.controller';
import { SuppliesService } from './supplies.service';

@Module({
    imports: [AuthModule],
    controllers: [SuppliesController],
    providers: [SuppliesService],
})
export class SuppliesModule {}
