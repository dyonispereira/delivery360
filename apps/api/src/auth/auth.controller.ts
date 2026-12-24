import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, Public } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import { ClientIp } from '../core/client-ip';
import { ChangePasswordDto, CodeDto, GoogleFinishDto, GoogleStartDto, LoginDto, PasswordAndCodeDto, PasswordDto, VerifyTwoFactorDto } from './auth.dto';
import { AuthService } from './auth.service';
import { googleEnabled } from './google-oauth';
import { TwoFactorService } from './two-factor.service';

/** Contra quem tenta adivinhar senha ou código: no máximo 10 tentativas por minuto do mesmo endereço (IP). */
const GuessLimit = () => Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 10, ttl: 60_000 } });

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  @Public()
  @GuessLimit()
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto, @ClientIp() ip: string) {
    return this.auth.login(dto.email, dto.password, dto.app, dto.deviceToken, ip);
  }

  /** Segunda etapa: código do app autenticador ou código de reserva. */
  @Public()
  @GuessLimit()
  @Post('two-factor/verify')
  @HttpCode(200)
  verify(@Body() dto: VerifyTwoFactorDto, @ClientIp() ip: string) {
    return this.auth.verifyTwoFactor(dto.ticket, dto.code, dto.trustDevice, ip);
  }

  /** O que a tela de login pode mostrar. */
  @Public()
  @Get('options')
  options() {
    return { google: googleEnabled() };
  }

  @Public()
  @GuessLimit()
  @Post('google/start')
  @HttpCode(200)
  googleStart(@Body() dto: GoogleStartDto) {
    return this.auth.googleStart(dto.challenge);
  }

  @Public()
  @GuessLimit()
  @Post('google/finish')
  @HttpCode(200)
  googleFinish(@Body() dto: GoogleFinishDto, @ClientIp() ip: string) {
    return this.auth.googleLogin(dto.code, dto.state, dto.verifier, dto.deviceToken, ip);
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.auth.me(user.id);
  }

  // ---------- Segurança da conta (cada pessoa mexe só na sua) ----------

  @Get('security')
  security(@CurrentUser() user: AuthUser) {
    return this.twoFactor.status(user.id);
  }

  /** Troca a própria senha: derruba as outras sessões e devolve uma nova para esta. */
  @GuessLimit()
  @Post('password')
  @HttpCode(200)
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user.id, dto.password, dto.newPassword);
  }

  @GuessLimit()
  @Post('two-factor/setup')
  @HttpCode(200)
  setup(@CurrentUser() user: AuthUser, @Body() dto: PasswordDto) {
    return this.twoFactor.setup(user.id, dto.password);
  }

  @GuessLimit()
  @Post('two-factor/enable')
  @HttpCode(200)
  enable(@CurrentUser() user: AuthUser, @Body() dto: CodeDto) {
    return this.twoFactor.enable(user.id, dto.code);
  }

  @GuessLimit()
  @Post('two-factor/recovery-codes')
  @HttpCode(200)
  renewCodes(@CurrentUser() user: AuthUser, @Body() dto: PasswordAndCodeDto) {
    return this.twoFactor.renewCodes(user.id, dto.password, dto.code);
  }

  @GuessLimit()
  @Post('two-factor/disable')
  @HttpCode(200)
  async disable(@CurrentUser() user: AuthUser, @Body() dto: PasswordAndCodeDto) {
    await this.twoFactor.disable(user.id, dto.password, dto.code);
    return this.twoFactor.status(user.id);
  }

  @Post('two-factor/forget-devices')
  @HttpCode(200)
  async forgetDevices(@CurrentUser() user: AuthUser) {
    await this.twoFactor.forgetDevices(user.id);
    return this.twoFactor.status(user.id);
  }

  @GuessLimit()
  @Post('google/link/start')
  @HttpCode(200)
  linkStart(@CurrentUser() user: AuthUser, @Body() dto: GoogleStartDto) {
    return this.auth.googleStart(dto.challenge, user.id);
  }

  @GuessLimit()
  @Post('google/link')
  @HttpCode(200)
  async link(@CurrentUser() user: AuthUser, @Body() dto: GoogleFinishDto) {
    await this.auth.googleLink(user.id, dto.code, dto.state, dto.verifier);
    return this.twoFactor.status(user.id);
  }

  @Post('google/unlink')
  @HttpCode(200)
  async unlink(@CurrentUser() user: AuthUser) {
    await this.auth.googleUnlink(user.id);
    return this.twoFactor.status(user.id);
  }
}
