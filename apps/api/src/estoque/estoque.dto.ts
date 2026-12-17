import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

const UNITS = ['KG', 'G', 'L', 'ML', 'UN'] as const;
const QTY = { maxDecimalPlaces: 3 } as const;

export class StockItemDto {
  @IsOptional() @IsInt() @Min(1) @Max(100_000_000) referenceCostCents?: number | null;
  @IsString() @MinLength(1, { message: 'Dê um nome ao item.' }) @MaxLength(80) name: string;
  @IsIn(UNITS, { message: 'Escolha a medida (kg, g, litro, ml ou unidade).' }) unit: (typeof UNITS)[number];
  /** Avisar quando o saldo ficar abaixo de (na medida do item). Vazio = sem aviso. */
  @IsOptional() @IsNumber(QTY) @Min(0) @Max(1_000_000) minQty?: number | null;
  /** Embalagem padrão da compra (ex.: Caixa com 15 un). */
  @IsOptional() @IsString() @MaxLength(30) packName?: string | null;
  @IsOptional() @IsNumber(QTY, { message: 'Conteúdo da embalagem inválido.' }) @Min(0.001, { message: 'O conteúdo da embalagem precisa ser maior que zero.' }) @Max(1_000_000) packSize?: number | null;
  /** Medida do conteúdo (ex.: ml num item em litros). Vazio = a medida do item. */
  @IsOptional() @IsIn(UNITS) packUnit?: (typeof UNITS)[number];
}

export class UpdateStockItemDto {
  @IsOptional() @IsInt() @Min(1) @Max(100_000_000) referenceCostCents?: number | null;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) name?: string;
  @IsOptional() @IsNumber(QTY) @Min(0) @Max(1_000_000) minQty?: number | null;
  @IsOptional() @IsString() @MaxLength(30) packName?: string | null;
  @IsOptional() @IsNumber(QTY, { message: 'Conteúdo da embalagem inválido.' }) @Min(0.001, { message: 'O conteúdo da embalagem precisa ser maior que zero.' }) @Max(1_000_000) packSize?: number | null;
  @IsOptional() @IsIn(UNITS) packUnit?: (typeof UNITS)[number];
  /** Nova medida do item: kg ↔ g e L ↔ ml convertem saldo, custo e fichas; outras só com o item sem uso. */
  @IsOptional() @IsIn(UNITS, { message: 'Escolha a medida (kg, g, litro, ml ou unidade).' }) unit?: (typeof UNITS)[number];
}

export class UnitChangeQuery {
  @IsIn(UNITS, { message: 'Escolha a medida (kg, g, litro, ml ou unidade).' }) para: (typeof UNITS)[number];
}

export class PurchaseLineDto {
  /** Item já cadastrado ou, sem ele, um item novo pelo nome e medida. */
  @IsOptional() @IsUUID() itemId?: string;
  @IsOptional() @IsString() @MaxLength(80) name?: string;
  @IsOptional() @IsIn(UNITS) unit?: (typeof UNITS)[number];
  /** Quantidade na medida do item (a granel). Com embalagens, vem de packs × packSize. */
  @IsOptional() @IsNumber(QTY, { message: 'Quantidade inválida.' }) @Min(0.001, { message: 'A quantidade precisa ser maior que zero.' }) @Max(1_000_000) qty?: number;
  /** Compra por embalagem: quantas embalagens (ex.: 2 caixas)... */
  @IsOptional() @IsNumber(QTY, { message: 'Número de embalagens inválido.' }) @Min(0.001, { message: 'Informe quantas embalagens.' }) @Max(100_000) packs?: number;
  /** ...e o conteúdo de cada uma (ex.: 15 un, 900 ml). Nunca zero. */
  @IsOptional() @IsNumber(QTY, { message: 'Conteúdo da embalagem inválido.' }) @Min(0.001, { message: 'O conteúdo da embalagem precisa ser maior que zero.' }) @Max(1_000_000) packSize?: number;
  /** Medida do conteúdo. Vazio = a medida do item. */
  @IsOptional() @IsIn(UNITS) packUnit?: (typeof UNITS)[number];
  @IsOptional() @IsString() @MaxLength(30) packName?: string;
  /** Valor total pago pela linha (como está na nota), em centavos. */
  @IsInt() @Min(0) @Max(100_000_000) totalCents: number;
}

export class PurchaseDto {
  @IsOptional() @IsString() @MaxLength(80) supplier?: string;
  @IsISO8601({ strict: true }, { message: 'Data da compra inválida.' }) date: string;
  @IsOptional() @IsISO8601({ strict: true }) dueDate?: string;
  @IsIn(['3.1', '3.2', '3.3'], { message: 'Escolha a conta: Alimentos, Bebidas ou Embalagens.' }) accountCode: '3.1' | '3.2' | '3.3';
  /** Pago na hora (sai do caixa) ou fica em contas a pagar. */
  @IsBoolean() paid: boolean;
  @IsArray() @ArrayMinSize(1, { message: 'Lance pelo menos um item.' }) @ArrayMaxSize(80) @ValidateNested({ each: true }) @Type(() => PurchaseLineDto) items: PurchaseLineDto[];
}

export class AdjustDto {
  /** Quanto tem de fato (contagem), na medida do item. */
  @IsNumber(QTY) @Min(0) @Max(1_000_000) countedQty: number;
  @IsIn(['AJUSTE', 'PERDA']) kind: 'AJUSTE' | 'PERDA';
  @IsOptional() @IsString() @MaxLength(200) note?: string;
}

/** Peso usado de verdade de uma matéria-prima (posição na receita), na medida dela. */
export class ProductionUsedDto {
  @IsInt() @Min(0) @Max(39) index: number;
  @IsNumber(QTY, { message: 'Quantidade usada inválida.' }) @Min(0) @Max(1_000_000) qty: number;
}

export class ProductionDto {
  @IsUUID() prepId: string;
  /** Quantas unidades ficaram prontas (ex.: 100 hambúrgueres). */
  @IsInt({ message: 'Informe quantas unidades ficaram prontas.' }) @Min(1) @Max(1_000_000) qty: number;
  /** Opcional: quanto foi usado de verdade. Sem valor = o previsto pela receita. */
  @IsOptional() @IsArray() @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => ProductionUsedDto) used?: ProductionUsedDto[];
}


export class ManualStockMoveDto {
  @IsUUID() requestId: string;
  @IsIn(['ENTRADA_AVULSA', 'SAIDA_AVULSA']) kind: 'ENTRADA_AVULSA' | 'SAIDA_AVULSA';
  @IsNumber(QTY) @Min(0.001) @Max(1_000_000) qty: number;
  @IsString() @MinLength(1) @MaxLength(200) note: string;
}

export class StockReportQuery {
  @IsISO8601({ strict: true }) from: string;
  @IsISO8601({ strict: true }) to: string;
}

export class WriteOffLineDto {
  @IsUUID() itemId: string;
  @IsNumber(QTY, { message: 'Quantidade inválida.' }) @Min(0.001, { message: 'Informe a quantidade.' }) @Max(1_000_000) qty: number;
}

/** Baixa interna: perda ou uso e consumo, com um ou mais itens do estoque. */
export class WriteOffDto {
  @IsIn(['PERDA', 'USO_CONSUMO'], { message: 'Escolha Perda ou Uso e consumo.' }) kind: 'PERDA' | 'USO_CONSUMO';
  @IsString() @MaxLength(30) reason: string;
  @IsOptional() @IsString() @MaxLength(200) note?: string;
  @IsArray() @ArrayMinSize(1, { message: 'Escolha pelo menos um item.' }) @ArrayMaxSize(40) @ValidateNested({ each: true }) @Type(() => WriteOffLineDto) items: WriteOffLineDto[];
  @IsUUID() requestId: string;
}
