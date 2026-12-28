import 'dotenv/config';
import { ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { NestFactory } from '@nestjs/core';
import {
  json,
  urlencoded,
  raw,
  static as serveStatic,
  type Request,
} from 'express';
import { mediaDirectory } from './common/storage/media-storage';
import { AppModule } from './app.module';
import { validateRuntimeConfiguration } from './common/utils/env-validation.util';

async function bootstrap() {
  validateRuntimeConfiguration();
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  // Accept the un-prefixed Facebook OAuth callback path (some deployments set
  // FACEBOOK_CALLBACK_URL=http://host/auth/facebook/callback) and forward it to
  // the canonical API route, preserving the query string.
  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.get('/auth/facebook/callback', (req: any, res: any) => {
    const original = typeof req.originalUrl === 'string' ? req.originalUrl : '';
    const queryIndex = original.indexOf('?');
    const search = queryIndex >= 0 ? original.slice(queryIndex) : '';
    res.redirect(307, `/api/v1/auth/facebook/callback${search}`);
  });
  app.use(helmet());
  app.use(
    '/uploads',
    serveStatic(mediaDirectory(), {
      setHeaders: (res) =>
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'),
    }),
  );
  app.use(
    '/api/v1/admin/media',
    raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '5mb' }),
  );
  app.use(
    json({
      limit: '10mb',
      // Preserve the exact raw JSON body so Meta webhook signatures can be
      // verified against `X-Hub-Signature-256`.
      verify: (req: Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = buf;
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: '10mb' }));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );
  const frontendOrigin =
    process.env.FRONTEND_ORIGIN ||
    'http://localhost:3001,http://localhost:3000';
  const allowedOrigins = frontendOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.enableCors({
    origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });
  await app.listen(process.env.PORT ?? 4001);
  console.log(`Application is running on: ${await app.getUrl()}`);
}
bootstrap();
