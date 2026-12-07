import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Queue } from 'bullmq';
import { EnvConfig } from '../../config/env.validation';
import { ABANDONED_CARTS_JOBS, ABANDONED_CARTS_QUEUE } from './abandoned-carts.constants';
import { AbandonedCartsService } from './abandoned-carts.service';

@Processor(ABANDONED_CARTS_QUEUE)
export class AbandonedCartsProcessor extends WorkerHost implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AbandonedCartsProcessor.name);

  constructor(
    @InjectQueue(ABANDONED_CARTS_QUEUE)
    private readonly queue: Queue,
    private readonly abandonedCartsService: AbandonedCartsService,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    const nodeEnv = this.config.get('NODE_ENV', { infer: true });
    if (nodeEnv === 'test') {
      return;
    }

    try {
      await this.queue.add(
        ABANDONED_CARTS_JOBS.SCAN_ABANDONED,
        {},
        {
          jobId: 'repeat-scan-abandoned-carts',
          repeat: { pattern: '*/30 * * * *' },
        },
      );
      this.logger.log('Worker de detección de carritos abandonados programado cada 30 minutos.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`No se pudo programar worker de carritos abandonados: ${msg}`);
    }
  }

  async process(job: Job): Promise<void> {
    if (job.name !== ABANDONED_CARTS_JOBS.SCAN_ABANDONED) {
      throw new Error(`Job de carrito abandonado desconocido: ${job.name}`);
    }
    await this.abandonedCartsService.scanAndNotifyAbandonedCarts();
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
    try {
      await this.worker.close();
    } catch {
      // Worker no inicializado en contexto export-openapi
    }
  }
}
