import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthTokenService, type AuthPrincipal } from '../auth/auth-token.service';
import { AuthService } from '../auth/auth.service';
import { hasServiceToken } from '../auth/service-token';
import { updateRequestContext } from '../observability/request-context';

const ADMIN_ROLES: readonly AuthPrincipal['role'][] = ['SUPER_ADMIN', 'DEPARTMENT_ADMIN', 'RULE_EDITOR', 'KNOWLEDGE_EDITOR', 'ANALYST', 'VIEWER'];

/**
 * "Is this a known caller?" — the worker's service token, or a signed-in admin.
 *
 * For a person, the token proves who signed in; the account itself is read from the database on
 * every request (Tahap 1 of docs/DEPARTMENT-SCOPING-PLAN.md). A disabled or deleted account is
 * refused at once, and `request.user` carries the role and departments as they are now, not as
 * they were at sign-in. RolesGuard and the data scope read them from there.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly tokens: AuthTokenService, private readonly accounts: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string | undefined>; user?: AuthPrincipal }>();
    if (hasServiceToken(request.headers)) return true;
    const bearer = request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!bearer) throw new UnauthorizedException('Login admin diperlukan');
    const principal = await this.accounts.activePrincipal(this.tokens.verify(bearer));
    if (!ADMIN_ROLES.includes(principal.role)) throw new UnauthorizedException('Admin role required');
    request.user = principal;
    // So a model call made for this request says whose it was.
    updateRequestContext({ admin_id: principal.sub });
    return true;
  }
}
