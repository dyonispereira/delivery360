import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { TEAM_ROLES, type TeamRole } from '@delivery360/shared';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class TeamMemberDto {
  @Transform(trim)
  @IsString()
  @MinLength(2, { message: 'Informe o nome da pessoa.' })
  @MaxLength(80)
  name: string;

  @Transform(trim)
  @IsEmail({}, { message: 'Informe um e-mail válido.' })
  email: string;

  /** Obrigatória para conta nova; na edição, vazio mantém a senha. */
  @IsOptional()
  @IsString()
  @MinLength(8, { message: 'A senha precisa ter pelo menos 8 caracteres.' })
  @MaxLength(60, { message: 'A senha pode ter no máximo 60 caracteres.' })
  password?: string;

  @IsIn(TEAM_ROLES, { message: 'Escolha um cargo da lista.' })
  role: TeamRole;
}
