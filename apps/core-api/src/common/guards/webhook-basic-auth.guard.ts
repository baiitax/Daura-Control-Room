import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { env, webhookBasicAuthConfigured } from '../../config/env';

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Basic-auth guard for inbound Africa's Talking webhooks (TRD §3.2).
 * Fails CLOSED: when AT_WEBHOOK_USERNAME/PASSWORD are unset every webhook
 * call is rejected — a misconfigured deployment can never accept forgeries.
 */
@Injectable()
export class WebhookBasicAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (!webhookBasicAuthConfigured()) {
      throw new UnauthorizedException(
        'Webhook credentials are not configured on this server',
      );
    }
    const request = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
    }>();
    const header = request.headers['authorization'] ?? '';
    if (!header.startsWith('Basic ')) {
      throw new UnauthorizedException('Missing basic credentials');
    }
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
    const separator = decoded.indexOf(':');
    if (separator < 0) throw new UnauthorizedException('Malformed credentials');
    const username = decoded.slice(0, separator);
    const password = decoded.slice(separator + 1);
    const ok =
      safeEqual(username, env.africaSTalking.webhookUsername) &&
      safeEqual(password, env.africaSTalking.webhookPassword);
    if (!ok) throw new UnauthorizedException('Invalid credentials');
    return true;
  }
}
