import { NestFactory } from '@nestjs/core';
import 'dotenv/config';
import cookieParser from 'cookie-parser';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'path';
import hbs from 'hbs';
import { AppModule } from './app.module';

function registerHandlebarsHelpers(target: any) {
  if (!target || typeof target.registerHelper !== 'function') {
    return;
  }

  target.registerHelper(
    'eq',
    (a: unknown, b: unknown) => String(a) === String(b),
  );
  target.registerHelper('or', (a: unknown, b: unknown) => Boolean(a || b));
  target.registerHelper('and', (a: unknown, b: unknown) => Boolean(a && b));
  target.registerHelper('gt', (a: unknown, b: unknown) => Number(a) > Number(b));
  target.registerHelper(
    'multiply',
    (a: unknown, b: unknown) => Number(a || 0) * Number(b || 0),
  );
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  app.use(cookieParser());
  app.use(require('express').urlencoded({ extended: true, limit: '2mb' }));
  app.use(require('express').json({ limit: '2mb' }));

  // Handlebars helpers for receipt.hbs & admin-dashboard.hbs
  const hbsAny = hbs as any;
  registerHandlebarsHelpers(hbsAny);
  registerHandlebarsHelpers(hbsAny?.handlebars);
  registerHandlebarsHelpers(hbsAny?.hbs?.handlebars);

  app.useStaticAssets(join(__dirname, '..', 'public'));
  app.setBaseViewsDir(join(__dirname, '..', 'views'));
  app.setViewEngine('hbs');

  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`🚀 सर्वर http://localhost:${port} पर चालू हो गया है!`);
}
bootstrap();
