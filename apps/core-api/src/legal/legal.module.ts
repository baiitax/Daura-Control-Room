import { Module, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { LegalController } from './legal.controller';
import { LegalService } from './legal.service';

/**
 * Legal dossier exporter (PRD FR-5.4). The BullMQ worker runs in-process on
 * command-api (single-instance sandbox; multi-instance deploys move the
 * worker to its own process — same queue name).
 */
@Module({
  controllers: [LegalController],
  providers: [LegalService],
})
export class LegalModule implements OnApplicationBootstrap, OnModuleDestroy {
  constructor(private readonly legal: LegalService) {}

  onApplicationBootstrap(): void {
    this.legal.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.legal.stop();
  }
}
