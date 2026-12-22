import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DAY_MSG = { message: 'Data inválida.' };

export class StoresPeriodQuery {
  @Matches(DAY, DAY_MSG) from: string;
  @Matches(DAY, DAY_MSG) to: string;
}

export class NetworkCustomersQuery {
  @IsOptional() @IsString() @MaxLength(80) busca?: string;
  /** "varias" = só quem comprou em 2 ou mais lojas. */
  @IsOptional() @IsIn(['varias']) filtro?: 'varias';
}

export class CatalogDiffQuery {
  /** Loja modelo. Vazia ou sem acesso = a primeira loja da pessoa. */
  @IsOptional() @IsUUID() origem?: string;
}

export class CatalogCopyItemDto {
  @IsUUID() destino: string;
  @IsUUID() productId: string;
  /** O que a tela mostrou (CatalogDiffRow.signature). */
  @IsString() @MaxLength(20_000) signature: string;
}

export class CatalogCopyDto {
  @IsUUID() origem: string;
  @IsArray()
  @ArrayMinSize(1, { message: 'Escolha pelo menos um produto.' })
  @ArrayMaxSize(300, { message: 'Copie até 300 produtos de cada vez.' })
  @ValidateNested({ each: true })
  @Type(() => CatalogCopyItemDto)
  itens: CatalogCopyItemDto[];
}
