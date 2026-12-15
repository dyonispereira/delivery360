import { Injectable } from '@nestjs/common';
import { ThrottlerException, ThrottlerGuard } from '@nestjs/throttler';
import { clientIp } from './client-ip';

/** Limite de tentativas por IP real (ver client-ip.ts), e não pelo X-Forwarded-For que o cliente pode inventar. */
@Injectable()
export class ClientIpThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    return clientIp(req as Parameters<typeof clientIp>[0]);
  }

  /** Mensagem em português no lugar de "ThrottlerException: Too Many Requests". */
  protected override async throwThrottlingException(): Promise<void> {
    throw new ThrottlerException('Muitas tentativas seguidas. Espere um minuto e tente de novo.');
  }
}
