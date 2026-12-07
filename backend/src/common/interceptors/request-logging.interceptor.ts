import { CallHandler, ExecutionContext, Injectable, Logger, NestInterceptor } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { ClsService } from 'nestjs-cls';
import { Observable, tap } from 'rxjs';
import { EnvConfig } from '../../config/env.validation';
import { CLS_TENANT_ID } from '../cls/cls.constants';
import { AppClsStore, RequestWithContext } from '../cls/cls.types';

@Injectable()
export class RequestLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HttpRequest');
  private readonly isTest: boolean;

  constructor(
    private readonly cls: ClsService<AppClsStore>,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {
    this.isTest = this.config.get('NODE_ENV', { infer: true }) === 'test';
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest<RequestWithContext>();
    const res = context.switchToHttp().getResponse<Response>();
    const requestId = this.cls.isActive() ? this.cls.getId() : undefined;

    if (requestId) {
      res.setHeader('x-request-id', requestId);
    }

    const startedAt = Date.now();

    return next.handle().pipe(
      tap({
        next: () => {
          if (this.isTest) return;
          this.logStructured(req, res.statusCode, Date.now() - startedAt, requestId);
        },
        error: (err: { status?: number }) => {
          if (this.isTest) return;
          this.logStructured(req, err?.status ?? 500, Date.now() - startedAt, requestId);
        },
      }),
    );
  }

  private logStructured(
    req: RequestWithContext,
    statusCode: number,
    durationMs: number,
    requestId: string | undefined,
  ): void {
    const tenantId =
      req.tenant?.id ?? req.tenantId ?? (this.cls.isActive() ? this.cls.get(CLS_TENANT_ID) : null);

    this.logger.log(
      JSON.stringify({
        event: 'http_request',
        requestId: requestId ?? null,
        tenantId: tenantId ?? null,
        actorType: req.user?.actorType ?? 'ANONYMOUS',
        method: req.method,
        path: req.originalUrl ?? req.url,
        statusCode,
        durationMs,
      }),
    );
  }
}
