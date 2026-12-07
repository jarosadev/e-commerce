import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { createDynamicCorsOriginValidator } from './common/security/cors-origin.validator';
import { EnvConfig } from './config/env.validation';
import { createSwaggerDocument } from './config/swagger.config';
import { DomainsService } from './modules/domains/domains.service';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  const configService = app.get<ConfigService<EnvConfig, true>>(ConfigService);
  const domainsService = app.get(DomainsService);

  const nodeEnv = configService.get('NODE_ENV', { infer: true });
  const port = configService.get('PORT', { infer: true });
  const frontendUrl = configService.get('FRONTEND_URL', { infer: true });
  const platformBaseDomain = configService.get('PLATFORM_BASE_DOMAIN', { infer: true });
  const trustProxy = configService.get('TRUST_PROXY', { infer: true });

  if (trustProxy || nodeEnv === 'production') {
    app.set('trust proxy', 1);
  }

  app.disable('x-powered-by');

  app.use(
    helmet({
      contentSecurityPolicy: nodeEnv === 'production' ? undefined : false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      frameguard: { action: 'deny' },
      noSniff: true,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts:
        nodeEnv === 'production'
          ? { maxAge: 31536000, includeSubDomains: true, preload: true }
          : false,
    }),
  );

  app.use(cookieParser());

  app.enableCors({
    origin: createDynamicCorsOriginValidator({
      frontendUrl,
      platformBaseDomain,
      domainsService,
    }),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-tenant-host',
      'x-tenant-slug',
      'x-request-id',
      'x-guest-token',
    ],
    exposedHeaders: ['x-request-id', 'Content-Disposition'],
  });

  app.setGlobalPrefix('api/v1');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  if (nodeEnv !== 'production') {
    SwaggerModule.setup('api/docs', app, () => createSwaggerDocument(app), {
      jsonDocumentUrl: 'api/docs-json',
      swaggerOptions: {
        persistAuthorization: true,
      },
    });
  }

  app.enableShutdownHooks();

  await app.listen(port);
  logger.log(`Backend ejecutándose en http://localhost:${port}/api/v1`);
  if (nodeEnv !== 'production') {
    logger.log(`Swagger UI disponible en http://localhost:${port}/api/docs`);
  }
}

void bootstrap();
