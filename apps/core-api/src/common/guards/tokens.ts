import { SetMetadata, createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { UserRole } from '@daura/shared-types';

/** Marks a route as accessible without a JWT (login, webhooks, health). */
export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

/** Capability required to execute the handler (checked against RBAC matrix). */
export const CAPABILITIES_KEY = 'requiredCapabilities';
export const Capabilities = (...capabilities: string[]) =>
  SetMetadata(CAPABILITIES_KEY, capabilities);

export interface AuthenticatedUser {
  sub: string;
  role: UserRole;
  pu_code: string | null;
  device_fingerprint: string | null;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthenticatedUser => {
    const request = context
      .switchToHttp()
      .getRequest<{ user?: AuthenticatedUser }>();
    return request.user as AuthenticatedUser;
  },
);

/** Request fields attached by guards for audit logging. */
export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}
