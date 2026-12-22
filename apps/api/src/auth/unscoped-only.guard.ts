import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { AuthPrincipal } from './auth-token.service';
import { scopeOf } from './departments';

/**
 * For actions that change something every department shares, such as the rule policy
 * (docs/DEPARTMENT-SCOPING-PLAN.md §2): an account limited to departments is refused, whatever
 * its role. Runs after AdminGuard and RolesGuard, so `request.user` is resolved by then.
 */
@Injectable()
export class UnscopedOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ user?: AuthPrincipal }>();
    if (scopeOf(request.user).all) return true;
    throw new ForbiddenException('Aksi ini berlaku untuk semua department, jadi hanya untuk akun tanpa batas department');
  }
}
