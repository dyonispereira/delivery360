import { BadRequestException, INestApplication, ValidationError, ValidationPipe } from '@nestjs/common';
import { translateValidationMessage } from './validation-messages';

/** Junta as mensagens de todos os campos (inclusive aninhados), já em português. */
function collect(errors: ValidationError[], parent = ''): string[] {
  return errors.flatMap((e) => {
    const path = parent ? `${parent}.${e.property}` : e.property;
    const own = Object.values(e.constraints ?? {}).map((m) => translateValidationMessage(m.startsWith(e.property) ? m.replace(e.property, path) : m));
    return [...own, ...collect(e.children ?? [], path)];
  });
}

/**
 * Cabeçalhos básicos de segurança em todas as respostas da API:
 * o navegador não "adivinha" o tipo do arquivo, a API não abre dentro de outro site
 * e, em produção, o navegador só fala com ela por HTTPS.
 */
export function securityHeaders(_req: unknown, res: { setHeader(name: string, value: string): void; removeHeader(name: string): void }, next: () => void) {
  res.removeHeader('X-Powered-By');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

/** Caractere nulo no endereço (%00): o Postgres não aceita e a API respondia erro interno. Recusa antes. */
export function rejectNullByte(req: { url?: string }, res: { statusCode: number; setHeader(name: string, value: string): void; end(body: string): void }, next: () => void) {
  if (!req.url?.includes('%00')) return next();
  res.statusCode = 400;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ message: 'Endereço inválido.', error: 'Bad Request', statusCode: 400 }));
}

/** Configuração comum ao servidor e aos testes e2e. */
export function setupApp(app: INestApplication) {
  (app.getHttpAdapter().getInstance() as { disable?: (name: string) => void }).disable?.('x-powered-by');
  app.use(securityHeaders);
  app.use(rejectNullByte);
  // Fotos do cardápio chegam em base64 no JSON (até 3 MB de imagem, ~4 MB em texto).
  (app as unknown as { useBodyParser?: (type: string, opts: { limit: string }) => void }).useBodyParser?.('json', { limit: '5mb' });
  app.useGlobalPipes(new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) => new BadRequestException(collect(errors)),
    }));
  const origins = (process.env.CORS_ORIGIN ?? 'http://localhost:3000').split(',').map((o) => o.trim());
  app.enableCors({ origin: origins, allowedHeaders: ['Content-Type', 'Authorization', 'x-tenant-id', 'x-customer-token', 'x-courier-session'] });
}
