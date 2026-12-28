import { Module } from '@nestjs/common';
import { AdminGuard } from '../rules/admin.guard';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';

/** PasswordService and AdminGuard's dependencies come from the global AuthModule. */
@Module({
  controllers: [AdminUsersController],
  providers: [AdminUsersService, AdminGuard],
  exports: [AdminUsersService],
})
export class AdminUsersModule {}
