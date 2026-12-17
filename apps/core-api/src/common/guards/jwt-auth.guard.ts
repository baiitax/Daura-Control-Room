import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as jwt from 'jsonwebtoken';
import type { UserRole } from '@daura/shared-types';
import { env } from '../../config/env';
import { CAPABILITIES_KEY, IS_PUBLIC_KEY, type AuthenticatedUser } from './tokens';
import { can, type Capability } from '@daura/shared-types';

/**
 * Global JWT bearer guard (TRD §1.1: 15-minute access tokens) plus the
 * capability check derived from the PRD §3 RBAC matrix. Routes marked
 * @Public() (agent login, webhooks, health) skip verification.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: AuthenticatedUser;
    }>();

    const header = request.headers['authorization'] ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) {
      throw new UnauthorizedException('Missing bearer token');
    }

    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, env.jwtAccessSecret) as jwt.JwtPayload;
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    const user: AuthenticatedUser = {
      sub: String(payload['sub'] ?? ''),
      role: payload['role'] as UserRole,
      pu_code: (payload['pu_code'] as string | null) ?? null,
      device_fingerprint:
        (payload['device_fingerprint'] as string | null) ?? null,
    };
    if (!user.sub || !user.role) {
      throw new UnauthorizedException('Token missing subject or role');
    }
    request.user = user;

    const required = this.reflector.getAllAndOverride<Capability[] | undefined>(
      CAPABILITIES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (required && required.length > 0) {
      const denied = required.filter((capability) => !can(user.role, capability));
      if (denied.length > 0) {
        // Authenticated but not permitted ⇒ 403 (401 stays for bad/missing
        // tokens only, so clients can tell the two failures apart).
        throw new ForbiddenException({
          code: 'CAPABILITY_DENIED',
          message: `RBAC denied: role ${user.role} lacks ${denied.join(', ')}`,
        });
      }
    }
    return true;
  }
}
