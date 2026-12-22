import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthPrincipal } from './auth-token.service';
import { ROLES_METADATA_KEY, type AdminRole } from './roles.decorator';

/**
 * Authorisation, as opposed to authentication.
 *
 * AdminGuard answers "is this a known caller?" and, until now, that was the only question asked
 * of a rule endpoint — every listed role was let through to every handler, so a VIEWER token
 * could POST as freely as a SUPER_ADMIN one. Hiding the buttons in React did not close that;
 * anyone with a token and curl was unaffected. This guard asks the second question, on the
 * server, and it runs after AdminGuard so it can read the principal AdminGuard resolved.
 *
 * The machine principal is refused outright. AdminGuard accepts `x-service-token` before it
 * looks at a role at all, and that token belongs to the worker: inheriting it here would give a
 * background process the ability to publish customer-facing wording. A role-restricted endpoint
 * is for a signed-in person only.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<AdminRole[] | undefined>(ROLES_METADATA_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required?.length) return true;

    const request = context.switchToHttp().getRequest<{ user?: AuthPrincipal }>();
    const principal = request.user;
    if (!principal) throw new ForbiddenException('Aksi ini hanya untuk pengguna yang login, bukan untuk service token');
    if (!required.includes(principal.role)) {
      throw new ForbiddenException(`Role ${principal.role} tidak berwenang. Dibutuhkan: ${required.join(' atau ')}`);
    }
    return true;
  }
}
