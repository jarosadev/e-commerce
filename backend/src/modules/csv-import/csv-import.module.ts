import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { PlansModule } from '../plans/plans.module';
import { StorageModule } from '../storage/storage.module';
import { CSV_IMPORTS_QUEUE } from './csv-import.constants';
import { CsvImportController } from './csv-import.controller';
import { CsvImportProcessor } from './csv-import.processor';
import { CsvImportService } from './csv-import.service';

@Module({
  imports: [BullModule.registerQueue({ name: CSV_IMPORTS_QUEUE }), PlansModule, StorageModule],
  controllers: [CsvImportController],
  providers: [CsvImportService, CsvImportProcessor],
  exports: [CsvImportService],
})
export class CsvImportModule {}
