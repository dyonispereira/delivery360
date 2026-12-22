import { IsBoolean, IsEmail, IsOptional, IsString, MinLength } from 'class-validator';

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
}
