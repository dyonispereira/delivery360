import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { setupApp } from './setup-app';
import { assertEnv } from './config/env';

async function bootstrap() {
  // Para antes de abrir a porta se faltar senha/chave ou se estiver com valor de exemplo (ver SEGURANCA.md).
  await ConfigModule.envVariablesLoaded; // espera o .env local (se houver) ser lido
  assertEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  // Atrás de proxy (Render, site na frente), o limite por IP precisa do IP real do cliente.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy) app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy === 'true');
  setupApp(app);
  const port = Number(process.env.PORT ?? 3333);
  await app.listen(port);
  console.log(`API Delivery360 em http://localhost:${port}`);
}

void bootstrap();
