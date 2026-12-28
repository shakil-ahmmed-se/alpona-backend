import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { RateLimit } from '../../common/guards/rate-limit.guard';
import { CurrentUser, Public } from './auth.guard';
import { AuthService } from './auth.service';
import type { AuthContext } from './auth.types';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @RateLimit(5, 60_000)
  @Post('register')
  register(
    @Body()
    body: {
      name: string;
      email: string;
      password: string;
      phone?: string;
    },
  ) {
    return this.authService.register(
      body.name,
      body.email,
      body.password,
      body.phone,
    );
  }

  @Public()
  @RateLimit(10, 60_000)
  @Post('login')
  login(
    @Body() body: { emailOrPhone?: string; email?: string; password: string },
  ) {
    return this.authService.login(
      body.emailOrPhone ?? body.email ?? '',
      body.password,
    );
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
  @RateLimit(20, 60_000)
  @Post('google')
  google(@Body() body: { idToken: string }) {
    // Email/name are derived from the verified Google token, never from the body.
    return this.authService.googleLogin(body?.idToken ?? '');
  }

  @Public()
  @RateLimit(20, 60_000)
  @Get('google/start')
  async googleStart(@Res() res: Response) {
    try {
      const url = await this.authService.startGoogleLogin();
      return res.redirect(url);
    } catch (err) {
      const error =
        err instanceof ServiceUnavailableException
          ? 'not_configured'
          : 'google_auth_failed';
      return res.redirect(
        this.authService.buildFrontendAuthRedirect({ error }),
      );
    }
  }

  @Public()
  @RateLimit(30, 60_000)
  @Get('google/callback')
  async googleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    const url = await this.authService.handleGoogleCallback({
      code,
      state,
      error,
    });
    return res.redirect(url);
  }

  @Public()
  @RateLimit(20, 60_000)
  @Post('google/exchange')
  googleExchange(@Body() body: { code: string }) {
    return this.authService.exchangeGoogleLoginCode(body?.code ?? '');
  }

  @Public()
  @RateLimit(20, 60_000)
  @Get('facebook/start')
  async facebookStart(@Res() res: Response) {
    try {
      const url = await this.authService.startFacebookLogin();
      return res.redirect(url);
    } catch (err) {
      const error =
        err instanceof ServiceUnavailableException
          ? 'not_configured'
          : 'facebook_auth_failed';
      return res.redirect(
        this.authService.buildFrontendAuthRedirect({
          provider: 'facebook',
          error,
        }),
      );
    }
  }

  @Public()
  @RateLimit(30, 60_000)
  @Get('facebook/callback')
  async facebookCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Query('error_reason') errorReason: string | undefined,
    @Res() res: Response,
  ) {
    const url = await this.authService.handleFacebookCallback({
      code,
      state,
      error,
      errorReason,
    });
    return res.redirect(url);
  }

  @Public()
  @RateLimit(20, 60_000)
  @Post('facebook/exchange')
  facebookExchange(@Body() body: { code: string }) {
    return this.authService.exchangeFacebookLoginCode(body?.code ?? '');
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
