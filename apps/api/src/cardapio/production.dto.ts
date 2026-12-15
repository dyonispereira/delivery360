import { PRINTER_MODEL_IDS, PRODUCTION_MODES, STATION_OUTPUTS } from '@delivery360/shared';
import { IsIn, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

/** Configurações > Produção e impressão. */
export class ProductionSettingsDto {
  @IsOptional() @IsIn([...PRODUCTION_MODES], { message: 'Produção: escolha "Tudo para a cozinha" ou "Separar cozinha e bar".' }) productionMode?: (typeof PRODUCTION_MODES)[number];
  @IsOptional() @IsIn([...STATION_OUTPUTS], { message: 'Cozinha: escolha monitor, impressora ou os dois.' }) kitchenOutput?: (typeof STATION_OUTPUTS)[number];
  @IsOptional() @IsIn([...STATION_OUTPUTS], { message: 'Bar: escolha monitor, impressora ou os dois.' }) barOutput?: (typeof STATION_OUTPUTS)[number];
  @IsOptional() @IsIn([58, 80], { message: 'Papel: 58 ou 80 mm.' }) kitchenWidthMm?: number;
  @IsOptional() @IsIn([58, 80], { message: 'Papel: 58 ou 80 mm.' }) barWidthMm?: number;
  /** Modelo da lista pronta (vazio = nenhum). A largura do papel segue o modelo. */
  @IsOptional() @IsIn(['', ...PRINTER_MODEL_IDS], { message: 'Modelo de impressora desconhecido.' }) kitchenPrinterModel?: string;
  @IsOptional() @IsIn(['', ...PRINTER_MODEL_IDS], { message: 'Modelo de impressora desconhecido.' }) barPrinterModel?: string;
}

/** Estação da categoria ou exceção do produto. Vazio (null) = cozinha / segue a categoria. */
export class StationRuleDto {
  @ValidateIf((_o, v) => v !== null) @IsIn(['KITCHEN', 'BAR'], { message: 'Estação: Cozinha ou Bar.' }) station!: 'KITCHEN' | 'BAR' | null;
}

export class PrintFailedDto {
  @IsOptional() @IsString() @MaxLength(200) reason?: string;
}

export class PrintClaimDto {
  @IsOptional() reprint?: boolean;
}
