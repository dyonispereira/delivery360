import { isStoreBoss } from '@delivery360/shared';
import type { CurrentTenant } from './tenant-context';
import type { ShellGroup, ShellItem, ShellSection } from '@/components/shell';
import type { IconName } from '@/components/icons';

/** Área do menu: só com as partes que a pessoa pode ver. Sem nenhuma, a área some; com uma só, vira um link direto. */
function area(label: string, icon: IconName, sections: (ShellSection | false)[]): ShellItem[] {
  const shown = sections.filter((s): s is ShellSection => !!s);
  if (!shown.length) return [];
  return [{ href: shown[0].href, label, icon, words: shown[0].words, sections: shown.length > 1 ? shown : undefined }];
}
/** words: o que a pessoa pode digitar na pesquisa do menu além do nome da tela. */
const s = (href: string, label: string, words?: string): ShellSection => ({ href, label, words });

/**
 * O menu inteiro da loja num lugar só: cada área abre as suas partes ali mesmo, e a tela não tem um segundo menu.
 * Ordem do dia: o que está acontecendo, o que se vende e quanto sobra. Até sete partes por área.
 */
export function restaurantMenu(tenant: CurrentTenant, manyStores: boolean): ShellGroup[] {
  if (tenant.role === 'WAITER') return [{ items: area('Salão', 'table', [s('/app/salao', 'Salão', 'mesas garçom conta qr taxa serviço')]) }];
  if (tenant.role === 'KITCHEN') return [{ items: area('Cozinha', 'kitchen', [s('/app/cozinha', 'Cozinha', 'bar kds comanda preparo tela')]) }];
  const has = (m: (typeof tenant.activeModules)[number]) => tenant.activeModules.includes(m);
  const boss = isStoreBoss(tenant.role);
  // Caixa: balcão, pedidos, salão e entregas. O resto do menu some para ele.
  const cashier = tenant.role === 'CASHIER';
  const cardapio = has('cardapio');
  const pdv = has('pdv');
  const entregas = has('entregas');
  // Financeiro (Gestão) é só do dono e do gerente.
  const gestao = has('gestao') && boss;
  return [
    {
      items: [
        ...area('Início', 'home', [!cashier && s('/app', 'Início', 'home painel vendas hoje resumo')]),
        ...area('Minhas lojas', 'store', manyStores ? [
          s('/app/lojas', 'Resumo'),
          s('/app/lojas?aba=comparar', 'Comparar'),
          s('/app/lojas?aba=resultado', 'Resultado'),
          s('/app/lojas?aba=cardapio', 'Copiar cardápio'),
          s('/app/lojas?aba=estoque', 'Estoque', 'insumo compra contagem perda fornecedor'),
          s('/app/lojas?aba=clientes', 'Clientes'),
        ] : []),
      ],
    },
    {
      items: [
        ...area('Pedidos', 'orders', [cardapio && s('/app/pedidos', 'Pedidos', 'novos preparo prontos detalhes imprimir cancelar')]),
        ...area('Cozinha', 'kitchen', [cardapio && !cashier && s('/app/cozinha', 'Cozinha', 'bar kds comanda preparo tela')]),
        ...area('Balcão', 'register', [
          pdv && s('/app/pdv', 'Vender', 'pdv venda cobrar receber pagamento pix cartao dinheiro'),
          pdv && s('/app/pdv?aba=telefone', 'Pedidos por telefone', 'ligação whatsapp'),
          pdv && s('/app/pdv?aba=caixa', 'Caixa', 'abrir fechar sangria suprimento troco gaveta dinheiro'),
          pdv && s('/app/pdv?aba=vendas', 'Vendas', 'cupom cancelar reimprimir historico'),
          pdv && s('/app/pdv?aba=fiado', 'Fiado', 'divida conta cliente dever'),
          pdv && boss && s('/app/pdv?aba=totens', 'Totens', 'autoatendimento'),
          pdv && boss && s('/app/pdv?aba=config', 'Nota e maquininha', 'fiscal nfce nfc-e impressora point stone mercado pago configurar'),
        ]),
        ...area('Salão', 'table', [has('salao') && s('/app/salao', 'Salão', 'mesas garçom conta qr taxa serviço')]),
        ...area('Entregas', 'bike', [
          entregas && s('/app/motoboy', 'Saída dos motoboys', 'entrega atribuir despachar retirada'),
          entregas && s('/app/entregas', 'Mapa', 'rota localização gps'),
          entregas && s('/app/entregas?aba=motoboys', 'Motoboys', 'entregador cadastro senha app placa'),
          entregas && boss && s('/app/entregas?aba=acerto', 'Acerto', 'pagar motoboy dinheiro'),
          entregas && s('/app/entregas?aba=avisos', 'Avisos', 'mensagem recado motoboy'),
          entregas && s('/app/entregas?aba=gorjetas', 'Gorjetas', 'caixinha'),
        ]),
      ],
    },
    ...(cashier ? [] : [{
      items: [
        ...area('Cardápio', 'menu', [
          cardapio && s('/app/cardapio', 'Produtos', 'cardapio categoria preço prato foto combo adicional ficha tecnica'),
          cardapio && s('/app/cardapio?aba=cupons', 'Cupons', 'desconto promoção campanha'),
          cardapio && boss && s('/app/cardapio?aba=preparos', 'Preparos', 'receita blend molho massa'),
          cardapio && boss && s('/app/cardapio?aba=estoque', 'Estoque', 'insumo compra contagem perda fornecedor'),
          cardapio && boss && s('/app/cardapio?aba=producao', 'Produção e impressão', 'impressora comanda bar cozinha'),
        ]),
        ...area('Loja online', 'phone', [
          cardapio && s('/app/cardapio?aba=loja', 'Dados da loja', 'horario logo capa pix pagamento asaas mercado pago whatsapp robo agendado endereço link'),
          cardapio && s('/app/cardapio?aba=bairros', 'Taxa de entrega', 'bairro distancia raio frete'),
          cardapio && boss && s('/app/cardapio?aba=canais', 'iFood e outros apps', '99food keeta canais integração comissão'),
        ]),
        ...area('Clientes', 'users', [
          cardapio && boss && s('/app/clientes', 'Carteira', 'cliente score sumidos aniversario'),
          cardapio && s('/app/fidelidade', 'Fidelidade', 'pontos cashback clube premio'),
          cardapio && boss && s('/app/cardapio?aba=marketing', 'WhatsApp marketing', 'campanha oferta mensagem disparo'),
          has('trafego') && s('/app/trafego', 'Anúncios', 'trafego pago meta facebook instagram'),
        ]),
      ],
    }]),
    {
      items: [
        ...area('Lucro', 'chart', [
          gestao && s('/app/gestao?aba=dre', 'Resultado (DRE)', 'lucro prejuizo despesas'),
          gestao && s('/app/gestao?aba=indicadores', 'Indicadores', 'grafico relatorio cmv ticket'),
          gestao && s('/app/gestao?aba=canais', 'Lucro por canal', 'ifood 99food keeta venda'),
          gestao && s('/app/gestao?aba=cmv', 'CMV por prato', 'cmv custo prato foto painel engenharia cardapio ficha tecnica preço simulador'),
          gestao && s('/app/gestao?aba=margem', 'Margem dos produtos', 'cmv custo preço'),
          gestao && s('/app/gestao?aba=promocoes', 'Promoções e prejuízo', 'desconto'),
          gestao && s('/app/gestao?aba=gerente', 'Gerente de lucro', 'perguntar ia assistente'),
        ]),
        ...area('Financeiro', 'wallet', [
          gestao && s('/app/gestao', 'Resumo', 'gestao vencidas'),
          gestao && s('/app/gestao?aba=pagar', 'Contas a pagar', 'boleto fornecedor despesa vencimento'),
          gestao && s('/app/gestao?aba=receber', 'Contas a receber', 'entrada repasse'),
          gestao && s('/app/gestao?aba=pessoas', 'Pessoas e folha', 'funcionario salario folga equipe ferias'),
          gestao && s('/app/gestao?aba=contas', 'Plano de contas', 'categoria'),
          gestao && s('/app/gestao?aba=impostos', 'Impostos e taxas', 'cmv alvo simples cartao meta'),
          boss && s('/app/faturas', 'Faturas Restora360', 'mensalidade plano comissão'),
        ]),
        // Só o dono cria e tira acessos.
        ...area('Equipe', 'lock', [(!tenant.role || tenant.role === 'OWNER') && s('/app/equipe', 'Equipe', 'usuario usuarios acesso senha login cargo gerente caixa garçom cozinha funcionario convidar')]),
      ],
    },
  ];
}
