import { Module } from '@nestjs/common';
import { FieldController } from './field.controller';
import { FieldService } from './field.service';
import { HealthController } from './health.controller';

@Module({
  controllers: [HealthController, FieldController],
  providers: [FieldService],
})
export class FieldModule {}
