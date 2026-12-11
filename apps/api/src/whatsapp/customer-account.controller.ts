import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Public } from '../access/access.decorators';
import { CustomerAccountService } from './customer-account.service';

const test = process.env.NODE_ENV === 'test';

export class CodeRequestDto {
  @IsString() @MaxLength(20) phone: string;
}
export class CodeVerifyDto {
  @IsString() @MaxLength(20) phone: string;
  @IsString() @Matches(/^\s*\d{6}\s*$/, { message: 'O código tem 6 números.' }) code: string;
}
export class CustomerProfileDto {
  @IsString() @MinLength(2, { message: 'Informe seu nome.' }) @MaxLength(80) name: string;
  @IsOptional() @IsInt() @Min(0) @Max(31) birthDay?: number | null;
  @IsOptional() @IsInt() @Min(0) @Max(12) birthMonth?: number | null;
  @IsOptional() @IsBoolean() marketingOptIn?: boolean;
  @IsIn(['CONVITE', 'PERFIL', 'CHECKOUT']) source: 'CONVITE' | 'PERFIL' | 'CHECKOUT';
}

/** Cadastro do cliente no cardápio digital: confirma o WhatsApp por código e salva aniversário e ofertas. */
@Public()
@Controller('public/stores/:slug/cliente')
export class CustomerAccountController {
  constructor(private readonly accounts: CustomerAccountService) {}

  /** Limite baixo por IP: cada código é uma mensagem no WhatsApp da loja. */
  @Throttle({ default: { limit: test ? 1000 : 5, ttl: 60_000 } })
  @Post('codigo')
  @HttpCode(200)
  requestCode(@Param('slug') slug: string, @Body() dto: CodeRequestDto) {
    return this.accounts.requestCode(slug, dto.phone);
  }

  @Throttle({ default: { limit: test ? 1000 : 10, ttl: 60_000 } })
  @Post('entrar')
  @HttpCode(200)
  verify(@Param('slug') slug: string, @Body() dto: CodeVerifyDto) {
    return this.accounts.verifyCode(slug, dto.phone, dto.code);
  }

  @Throttle({ default: { limit: test ? 1000 : 30, ttl: 60_000 } })
  @Get()
  profile(@Param('slug') slug: string, @Headers('x-customer-token') token?: string) {
    return this.accounts.profile(slug, token);
  }

  @Throttle({ default: { limit: test ? 1000 : 10, ttl: 60_000 } })
  @Put()
  save(@Param('slug') slug: string, @Body() dto: CustomerProfileDto, @Headers('x-customer-token') token?: string) {
    return this.accounts.saveProfile(slug, token, dto);
  }
}
