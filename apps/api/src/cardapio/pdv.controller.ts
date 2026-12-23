import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentTenant, CurrentUser, OpenTo, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { FiscalService } from '../fiscal/fiscal.service';
import { receiptPdf } from '../fiscal/receipt-pdf';
import { CancelSaleDto, CashMovementDto, FiadoLimitDto, FiadoPaymentDto, CloseCashDto, EmitNfceDto, FiscalSettingsDto, OpenCashDto, PdvPixDto, PdvSaleDto, PointChargeDto, PointLinkDto, PointRegisterDto, StoneMachineDto, StoneSettingsDto, PhoneOrderDto, PhoneQuoteDto, PhoneReceiveDto, PhoneSwitchDto, TotemDto, TotemPayDto, UpdateTotemDto } from './cardapio.dto';
import { PdvPhoneService } from './pdv-phone.service';
import { FiadoService } from './fiado.service';
import { PdvService } from './pdv.service';
import { PdvPixService } from './pdv-pix.service';
import { PdvPointService } from './pdv-point.service';
import { PdvStoneService } from './pdv-stone.service';
import { TotemService } from './totem.service';

const UUID = new ParseUUIDPipe();

/**
 * PDV de balcão e caixa: dono, gerente e funcionários. Cancelar venda e mudar dados fiscais: dono e gerente.
 * O cupom (não fiscal ou NFC-e) sai em JSON (para a impressora térmica) ou em PDF.
 */
@RequireModule('pdv')
@OpenTo('CASHIER')
@Controller('cardapio/pdv')
export class PdvController {
  constructor(
    private readonly pdv: PdvService,
    private readonly fiscal: FiscalService,
    private readonly totem: TotemService,
    private readonly pix: PdvPixService,
    private readonly phone: PdvPhoneService,
    private readonly fiado: FiadoService,
    private readonly point: PdvPointService,
    private readonly stone: PdvStoneService,
  ) {}

  // ---------- Fiado: quem deve, extrato, recebimento e limite ----------

  @Get('fiado')
  fiadoList(@CurrentTenant() t: TenantContext, @Query('todos') all?: string) {
    return this.fiado.list(t.tenantId, all === '1');
  }

  @Get('fiado/:customerId')
  fiadoDetail(@CurrentTenant() t: TenantContext, @Param('customerId', UUID) id: string) {
    return this.fiado.detail(t.tenantId, id);
  }

  @Post('fiado/:customerId/pagamentos')
  fiadoReceive(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('customerId', UUID) id: string, @Body() dto: FiadoPaymentDto) {
    return this.fiado.receive(t.tenantId, u.id, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('fiado/:customerId/limite')
  fiadoLimit(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('customerId', UUID) id: string, @Body() dto: FiadoLimitDto) {
    return this.fiado.setLimit(t.tenantId, u.id, id, dto);
  }

  // ---------- Pedido por telefone: retirada no balcão ou entrega ----------

  @Get('telefone/opcoes')
  phoneOptions(@CurrentTenant() t: TenantContext) {
    return this.phone.options(t.tenantId);
  }

  @Post('telefone/previa')
  phoneQuote(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PhoneQuoteDto) {
    return this.phone.quote(t.tenantId, u.id, dto);
  }

  @Get('telefone/cliente')
  phoneCustomer(@CurrentTenant() t: TenantContext, @Query('telefone') phone?: string) {
    return this.phone.customer(t.tenantId, phone ?? '').then((c) => ({ customer: c }));
  }

  @Get('telefone/pedidos')
  phoneList(@CurrentTenant() t: TenantContext) {
    return this.phone.list(t.tenantId);
  }

  @Post('telefone/pedidos')
  phoneCreate(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PhoneOrderDto) {
    return this.phone.create(t.tenantId, u.id, dto);
  }

  @Post('telefone/pedidos/:id/receber')
  phoneReceive(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: PhoneReceiveDto) {
    return this.phone.receive(t.tenantId, u.id, id, dto);
  }

  @Post('telefone/pedidos/:id/pagar-no-local')
  phoneSwitch(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: PhoneSwitchDto) {
    return this.phone.switchToOnSite(t.tenantId, u.id, id, dto.method, dto.changeForCents);
  }

  // ---------- Pix no balcão: QR Code na tela do caixa, a venda fecha quando o Pix cai ----------

  @Post('pix')
  createPix(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PdvPixDto) {
    return this.pix.create(t.tenantId, u.id, dto.amountCents, dto.document, dto.totemOrderId);
  }

  @Get('pix/:id')
  pixStatus(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.pix.status(t.tenantId, id);
  }

  @Post('pix/:id/cancelar')
  cancelPix(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.pix.cancel(t.tenantId, u.id, id);
  }

  @Post('pix/:id/simular')
  simulatePix(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.pix.simulate(t.tenantId, id);
  }

  // ---------- Maquininha Point (Mercado Pago): cadastro pela loja e cobrança do caixa ----------

  @TenantRoles('OWNER', 'MANAGER')
  @Get('maquininhas')
  machines(@CurrentTenant() t: TenantContext) {
    return this.point.settings(t.tenantId);
  }

  /** Cria o caixa no Mercado Pago (e a loja, na primeira vez) para o dono escolher ao ler o QR da máquina. */
  @TenantRoles('OWNER', 'MANAGER')
  @Post('maquininhas/caixa')
  createRegister(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PointRegisterDto) {
    return this.point.createRegister(t.tenantId, u.id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('maquininhas/procurar')
  findMachines(@CurrentTenant() t: TenantContext) {
    return this.point.findTerminals(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('maquininhas/ligar')
  linkMachine(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PointLinkDto) {
    return this.point.link(t.tenantId, u.id, dto.terminalId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('maquininhas/:id/desligar')
  unlinkMachine(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.point.unlink(t.tenantId, u.id, id);
  }

  /** Cobranças sem venda: esperando na máquina ou já pagas (a tela foi fechada antes de finalizar). */
  @Get('maquininha/cobrancas')
  openCharges(@CurrentTenant() t: TenantContext) {
    return this.point.open(t.tenantId);
  }

  @Post('maquininha/cobrancas')
  createCharge(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PointChargeDto) {
    return this.point.create(t.tenantId, u.id, dto);
  }

  @Get('maquininha/cobrancas/:id')
  chargeStatus(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.point.status(t.tenantId, id);
  }

  @Post('maquininha/cobrancas/:id/cancelar')
  cancelCharge(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.point.cancel(t.tenantId, u.id, id);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('maquininha/cobrancas/:id/devolver')
  refundCharge(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.point.refundLoose(t.tenantId, u.id, id);
  }

  /** Pergunta ao provedor agora (ex.: depois de estornar na própria maquininha Stone). */
  @Post('maquininha/cobrancas/:id/conferir')
  recheckCharge(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.point.recheck(t.tenantId, id);
  }

  // ---------- Maquininha Stone (Connect): conta da loja e máquinas. A chave e a senha do aviso são só do dono ----------

  @TenantRoles('OWNER', 'MANAGER')
  @Get('stone')
  stoneSettings(@CurrentTenant() t: TenantContext) {
    return this.stone.settings(t.tenantId, t.role !== 'MANAGER');
  }

  @TenantRoles('OWNER')
  @Put('stone')
  async saveStone(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: StoneSettingsDto) {
    await this.stone.save(t.tenantId, u.id, dto);
    return this.stone.settings(t.tenantId, true);
  }

  @TenantRoles('OWNER')
  @Post('stone/desconectar')
  async disconnectStone(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser) {
    await this.stone.disconnect(t.tenantId, u.id);
    return this.stone.settings(t.tenantId, true);
  }

  @TenantRoles('OWNER')
  @Post('stone/maquininhas')
  async addStoneMachine(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: StoneMachineDto) {
    await this.stone.addMachine(t.tenantId, u.id, dto);
    return this.stone.settings(t.tenantId, true);
  }

  @TenantRoles('OWNER')
  @Post('stone/maquininhas/:id/remover')
  async removeStoneMachine(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    await this.stone.removeMachine(t.tenantId, u.id, id);
    return this.stone.settings(t.tenantId, true);
  }

  // ---------- Totem: cadastro e pedidos esperando pagamento no caixa ----------

  @Get('totens')
  totems(@CurrentTenant() t: TenantContext) {
    return this.totem.list(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('totens')
  createTotem(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: TotemDto) {
    return this.totem.create(t.tenantId, u.id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('totens/:id')
  updateTotem(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: UpdateTotemDto) {
    return this.totem.update(t.tenantId, u.id, id, dto);
  }

  @Get('totem/pedidos')
  totemPending(@CurrentTenant() t: TenantContext) {
    return this.totem.pending(t.tenantId);
  }

  @Post('totem/pedidos/:id/receber')
  totemPay(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: TotemPayDto) {
    return this.totem.pay(t.tenantId, u.id, id, dto);
  }

  @Post('totem/pedidos/:id/descartar')
  totemDiscard(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.totem.cancelPending(t.tenantId, u.id, id);
  }

  @Get('caixa')
  async current(@CurrentTenant() t: TenantContext) {
    const [session, fiscal, pixQr, machines, storeClosed] = await Promise.all([this.pdv.current(t.tenantId), this.fiscal.settings(t.tenantId), this.pix.available(t.tenantId), this.point.ready(t.tenantId), this.pdv.storeIsClosed(t.tenantId)]);
    // pixQr: a loja tem conta Asaas, então o Pix do balcão sai com QR Code na tela.
    // machines: maquininhas (Point ou Stone) ligadas ao caixa (débito e crédito vão direto para a tela da máquina).
    return { session, storeClosed, pixQr, machines, nfce: { available: fiscal.enabled && fiscal.missing.length === 0, defaultReceipt: fiscal.pdvReceipt, environment: fiscal.environment } };
  }

  @Post('caixa/abrir')
  open(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: OpenCashDto) {
    return this.pdv.open(t.tenantId, u.id, dto);
  }

  @Post('caixa/movimento')
  movement(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: CashMovementDto) {
    return this.pdv.movement(t.tenantId, u.id, dto);
  }

  @Post('caixa/fechar')
  close(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: CloseCashDto) {
    return this.pdv.close(t.tenantId, u.id, dto);
  }

  @Get('caixas')
  history(@CurrentTenant() t: TenantContext) {
    return this.pdv.history(t.tenantId);
  }

  @Get('caixas/:id')
  session(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.pdv.session(t.tenantId, id);
  }

  @Post('vendas')
  sale(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PdvSaleDto) {
    return this.pdv.sale(t.tenantId, u.id, dto);
  }

  @Get('vendas')
  sales(@CurrentTenant() t: TenantContext, @Query('caixa') caixa?: string) {
    return this.pdv.sales(t.tenantId, caixa && /^[0-9a-f-]{36}$/i.test(caixa) ? caixa : undefined);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('vendas/:id/cancelar')
  cancel(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: CancelSaleDto) {
    return this.pdv.cancelSale(t.tenantId, u.id, id, dto.reason, dto.refundCard);
  }

  // ---------- Cupom e NFC-e (vale para qualquer pedido da loja) ----------

  @Get('pedidos/:id/cupom')
  receipt(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Query('tipo') tipo?: string) {
    return this.fiscal.receipt(t.tenantId, id, tipo === 'NFCE' || tipo === 'NAO_FISCAL' ? tipo : undefined);
  }

  @Get('pedidos/:id/cupom.pdf')
  async receiptPdf(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Res() res: Response, @Query('tipo') tipo?: string) {
    const r = await this.fiscal.receipt(t.tenantId, id, tipo === 'NFCE' || tipo === 'NAO_FISCAL' ? tipo : undefined);
    const pdf = await receiptPdf(r);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${r.kind === 'NFCE' ? 'nfce' : 'cupom'}-${r.number}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(pdf);
  }

  @Post('pedidos/:id/nfce')
  async emit(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: EmitNfceDto) {
    const { payload: _p, ...doc } = await this.fiscal.emit(t.tenantId, u.id, id, dto.document);
    return doc;
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('pedidos/:id/nfce/cancelar')
  async cancelNfce(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: CancelSaleDto) {
    const doc = await this.fiscal.cancel(t.tenantId, u.id, id, dto.reason);
    return { cancelled: !!doc };
  }

  @Get('notas')
  notes(@CurrentTenant() t: TenantContext) {
    return this.fiscal.list(t.tenantId);
  }

  @Get('fiscal')
  settings(@CurrentTenant() t: TenantContext) {
    return this.fiscal.settings(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('fiscal')
  saveSettings(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: FiscalSettingsDto) {
    return this.fiscal.updateSettings(t.tenantId, u.id, dto);
  }
}
