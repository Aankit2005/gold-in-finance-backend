import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get(ConfigService);

  // The web frontend forwards the real visitor IP in X-Forwarded-For. Trust exactly ONE proxy hop so
  // rate limiting and login lockouts see each visitor, not the frontend server.
  // Keep this backend reachable only from the frontend/private network (never directly from the internet).
  app.set('trust proxy', 1);
  app.use(helmet());
  app.enableCors({
    origin: config.getOrThrow<string>('CORS_ORIGINS').split(',').map((s) => s.trim()),
    credentials: true,
  });
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));

  const swagger = new DocumentBuilder()
    .setTitle('Digital Gold Nepal API')
    .setDescription('DEMO DATA ONLY. Simulated prices, suppliers, payments and balances.')
    .setVersion('0.1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swagger));

  const port = config.get<number>('PORT', 3000);
  await app.listen(port);
  new Logger('Bootstrap').log(`API running on http://localhost:${port}/api/v1  |  Docs: http://localhost:${port}/docs  |  mode=${config.get('APP_MODE')}`);
}

void bootstrap();
