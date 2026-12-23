import { IsBoolean, IsEmail, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @IsEmail({}, { message: 'E-mail inválido.' })
  email: string;

  @IsString()
  @MinLength(1, { message: 'Informe a senha.' })
  password: string;

  /** Entrou pelo app do dono: a sessão dura mais (não pede a senha todo dia). */
  @IsOptional()
  @IsBoolean()
  app?: boolean;

  /** Chave do aparelho em que a pessoa marcou "não pedir por 30 dias". */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  deviceToken?: string;
}

export class VerifyTwoFactorDto {
  @IsString()
  @MaxLength(2000)
  ticket: string;

  @IsString()
  @MaxLength(40)
  code: string;

  @IsOptional()
  @IsBoolean()
  trustDevice?: boolean;
}

export class PasswordDto {
  @IsString()
  @MinLength(1, { message: 'Informe a senha.' })
  @MaxLength(200)
  password: string;
}

export class ChangePasswordDto extends PasswordDto {
  @IsString()
  @MinLength(8, { message: 'A senha nova precisa ter pelo menos 8 caracteres.' })
  @MaxLength(72, { message: 'A senha nova deve ter no máximo 72 caracteres.' })
  newPassword: string;
}

export class CodeDto {
  @IsString()
  @MaxLength(40)
  code: string;
}

export class PasswordAndCodeDto extends PasswordDto {
  @IsString()
  @MaxLength(40)
  code: string;
}

export class GoogleStartDto {
  /** SHA-256 (base64url) de um segredo que fica só no navegador que começou o login. */
  @Matches(/^[\w-]{43}$/, { message: 'Pedido inválido.' })
  challenge: string;
}

export class GoogleFinishDto {
  @IsString()
  @MaxLength(2000)
  code: string;

  @IsString()
  @MaxLength(2000)
  state: string;

  @Matches(/^[\w-]{43,128}$/, { message: 'Pedido inválido.' })
  verifier: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  deviceToken?: string;
}

export class ResetTwoFactorDto {
  @IsEmail({}, { message: 'E-mail inválido.' })
  email: string;
}
