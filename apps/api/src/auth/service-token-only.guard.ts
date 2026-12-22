import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { hasServiceToken } from './service-token';

/**
 * The worker's endpoints: the pipeline steps and the maintenance jobs (audit 2026-11-19,
 * docs/DEPARTMENT-SCOPING-PLAN.md Tahap 0).
 *
 * These were behind AdminGuard alone, which admits any signed-in role. `internal/complete` takes
 * the reply plan from its caller, so a VIEWER with curl could have the business number send any
 * text to any number. A person never needs these; the dashboard has its own endpoints for every
 * action a person takes. So a bearer token is refused outright, whatever its role.
 *
 * Used on its own, not after AdminGuard: it answers the only question these endpoints have.
 */
@Injectable()
export class ServiceTokenOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    if (hasServiceToken(request.headers)) return true;
    if (request.headers.authorization) throw new ForbiddenException('This endpoint is for the worker only');
    throw new UnauthorizedException('Service token required');
  }
}
