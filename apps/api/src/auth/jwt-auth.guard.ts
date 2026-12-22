import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthTokenService, type AuthPrincipal } from './auth-token.service';

export interface AuthenticatedRequest { headers: Record<string, string | undefined>; user?: AuthPrincipal; }

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly tokens: AuthTokenService) {}
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = request.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) throw new UnauthorizedException('Login admin diperlukan');
    request.user = this.tokens.verify(token);
    return true;
  }
}
