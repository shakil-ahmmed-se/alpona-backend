import { Body, Controller, Get, Post } from '@nestjs/common';
import { RateLimit } from '../../common/guards/rate-limit.guard';
import { CurrentUser, Public } from './auth.guard';
import { AuthService } from './auth.service';
import type { AuthContext } from './auth.types';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @RateLimit(10, 60_000)
  @Post('login')
  login(@Body() body: { emailOrPhone?: string; email?: string; password: string }) {
    return this.authService.login(body.emailOrPhone ?? body.email ?? '', body.password);
  }

  @Public()
  @RateLimit(5, 60_000)
  @Post('otp/send')
  sendOtp(@Body() body: { phone: string }) {
    return this.authService.sendOtp(body.phone);
  }

  @Public()
  @RateLimit(10, 60_000)
  @Post('otp/verify')
  verifyOtp(@Body() body: { phone: string; code: string }) {
    return this.authService.verifyOtp(body.phone, body.code);
  }

  @Public()
  @RateLimit(10, 60_000)
  @Post('google')
  google(@Body() body: { idToken: string; email?: string; name?: string }) {
    return this.authService.googleLogin(body.idToken, body.email, body.name);
  }

  @Get('me')
  me(@CurrentUser() user: AuthContext) {
    return this.authService.me(user);
  }

  @Post('logout')
  logout() {
    return { success: true };
  }
}
