import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthTokenService } from './auth-token.service';
import { GoogleLoginService } from './google-login.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { LoginThrottle } from './login-throttle';
import { PasswordService } from './password.service';
import { RolesGuard } from './roles.guard';
import { ServiceTokenOnlyGuard } from './service-token-only.guard';

@Global()
@Module({ controllers: [AuthController], providers: [AuthService, GoogleLoginService, AuthTokenService, PasswordService, LoginThrottle, JwtAuthGuard, RolesGuard, ServiceTokenOnlyGuard], exports: [AuthService, GoogleLoginService, AuthTokenService, PasswordService, JwtAuthGuard, RolesGuard, ServiceTokenOnlyGuard] })
export class AuthModule {}
