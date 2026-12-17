import { Global, Module } from '@nestjs/common';
import { SocketIoService } from './socket.service';

/**
 * Situation Room WebSocket gateway (TRD §3.1). Registered only by the
 * command-api entry point — field-api never serves sockets.
 */
@Global()
@Module({
  providers: [SocketIoService],
  exports: [SocketIoService],
})
export class SocketModule {}
