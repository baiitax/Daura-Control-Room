import { Module } from '@nestjs/common';
import { IrevController } from './irev.controller';
import { IrevService } from './irev.service';

@Module({
  controllers: [IrevController],
  providers: [IrevService],
})
export class IrevModule {}
