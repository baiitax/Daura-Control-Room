import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';

/**
 * Controller-free auth provider module. Both entry points need AuthService
 * (field-api: agent login; command-api: desk login) but only field-api
 * mounts the public AuthController — importing this module never exposes
 * routes on cmd-api.
 */
@Module({
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthCoreModule {}
