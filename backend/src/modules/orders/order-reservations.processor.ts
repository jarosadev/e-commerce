import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Queue } from 'bullmq';
import { EnvConfig } from '../../config/env.validation';
import { ORDER_RESERVATIONS_JOBS, ORDER_RESERVATIONS_QUEUE } from './orders.constants';
import { OrdersService } from './orders.service';

@Processor(ORDER_RESERVATIONS_QUEUE)
export class OrderReservationsProcessor
  extends WorkerHost
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(OrderReservationsProcessor.name);

  constructor(
    @InjectQueue(ORDER_RESERVATIONS_QUEUE)
    private readonly queue: Queue,
    private readonly ordersService: OrdersService,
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
        ORDER_RESERVATIONS_JOBS.EXPIRE_PENDING,
        {},
        {
          jobId: 'repeat-expire-order-reservations',
          repeat: { pattern: '*/15 * * * *' },
        },
      );
      this.logger.log('Worker de expiración de reservas de stock programado cada 15 minutos.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`No se pudo programar worker de reservas de stock: ${msg}`);
    }
  }

  async process(job: Job): Promise<void> {
    if (job.name !== ORDER_RESERVATIONS_JOBS.EXPIRE_PENDING) {
      throw new Error(`Job de reserva desconocido: ${job.name}`);
    }
    await this.ordersService.expirePendingReservations();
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
