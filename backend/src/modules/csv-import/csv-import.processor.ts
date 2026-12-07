import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import { Job } from 'bullmq';
import { CSV_IMPORTS_QUEUE, CSV_IMPORT_JOBS, CsvImportJobPayload } from './csv-import.constants';
import { CsvImportService } from './csv-import.service';

@Processor(CSV_IMPORTS_QUEUE)
export class CsvImportProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(CsvImportProcessor.name);

  constructor(private readonly csvImportService: CsvImportService) {
    super();
  }

  async process(job: Job<CsvImportJobPayload>): Promise<void> {
    if (job.name !== CSV_IMPORT_JOBS.PROCESS_FILE) {
      throw new Error(`Job de importación CSV desconocido: ${job.name}`);
    }

    this.logger.log(`Procesando importación CSV ${job.data.jobId} (tenant=${job.data.tenantId})`);
    await this.csvImportService.processImportJob(
      job.data.tenantId,
      job.data.jobId,
      job.data.inlineCsvContent,
    );
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.worker.close();
    } catch {
      // Worker no inicializado en contexto export-openapi
    }
  }
}
