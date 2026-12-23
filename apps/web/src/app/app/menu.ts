import type { CurrentTenant } from './tenant-context';
import type { ShellGroup, ShellItem, ShellSection } from '@/components/shell';
import type { IconName } from '@/components/icons';

/** Área do menu: só com as partes que a pessoa pode ver. Sem nenhuma, a área some; com uma só, vira um link direto. */
function area(label: string, icon: IconName, sections: (ShellSection | false)[]): ShellItem[] {
  const shown = sections.filter((s): s is ShellSection => !!s);
  if (!shown.length) return [];
  return [{ href: shown[0].href, label, icon, sections: shown.length > 1 ? shown : undefined }];
}
const s = (href: string, label: string): ShellSection => ({ href, label });

/**
 * O menu inteiro da loja num lugar só: cada área abre as suas partes ali mesmo, e a tela não tem um segundo menu.
 * Ordem do dia: o que está acontecendo, o que se vende e quanto sobra. Até sete partes por área.
 */
export function restaurantMenu(tenant: CurrentTenant, manyStores: boolean): ShellGroup[] {
  if (tenant.role === 'WAITER') return [{ items: area('Salão', 'table', [s('/app/salao', 'Salão')]) }];
  const has = (m: (typeof tenant.activeModules)[number]) => tenant.activeModules.includes(m);
  const boss = !tenant.role || tenant.role === 'OWNER' || tenant.role === 'MANAGER';
  const cardapio = has('cardapio');
  const pdv = has('pdv');
  const entregas = has('entregas');
  // Financeiro (Gestão) é só do dono e do gerente.
  const gestao = has('gestao') && tenant.role !== 'STAFF';
  return [
    {
      items: [
        ...area('Início', 'home', [s('/app', 'Início')]),
        ...area('Minhas lojas', 'store', manyStores ? [
          s('/app/lojas', 'Resumo'),
          s('/app/lojas?aba=comparar', 'Comparar'),
          s('/app/lojas?aba=resultado', 'Resultado'),
          s('/app/lojas?aba=cardapio', 'Copiar cardápio'),
          s('/app/lojas?aba=estoque', 'Estoque'),
          s('/app/lojas?aba=clientes', 'Clientes'),
        ] : []),
      ],
    },
    {
      items: [
        ...area('Pedidos', 'orders', [cardapio && s('/app/pedidos', 'Pedidos')]),
        ...area('Cozinha', 'kitchen', [cardapio && s('/app/cozinha', 'Cozinha')]),
        ...area('Balcão', 'register', [
          pdv && s('/app/pdv', 'Vender'),
          pdv && s('/app/pdv?aba=telefone', 'Pedidos por telefone'),
          pdv && s('/app/pdv?aba=caixa', 'Caixa'),
          pdv && s('/app/pdv?aba=vendas', 'Vendas'),
          pdv && s('/app/pdv?aba=fiado', 'Fiado'),
          pdv && boss && s('/app/pdv?aba=totens', 'Totens'),
          pdv && boss && s('/app/pdv?aba=config', 'Nota e maquininha'),
        ]),
        ...area('Salão', 'table', [has('salao') && s('/app/salao', 'Salão')]),
        ...area('Entregas', 'bike', [
          entregas && s('/app/motoboy', 'Saída dos motoboys'),
          entregas && s('/app/entregas', 'Mapa'),
          entregas && s('/app/entregas?aba=motoboys', 'Motoboys'),
          entregas && boss && s('/app/entregas?aba=acerto', 'Acerto'),
          entregas && s('/app/entregas?aba=avisos', 'Avisos'),
          entregas && s('/app/entregas?aba=gorjetas', 'Gorjetas'),
        ]),
      ],
    },
    {
      items: [
        ...area('Cardápio', 'menu', [
          cardapio && s('/app/cardapio', 'Produtos'),
          cardapio && s('/app/cardapio?aba=cupons', 'Cupons'),
          cardapio && boss && s('/app/cardapio?aba=preparos', 'Preparos'),
          cardapio && boss && s('/app/cardapio?aba=estoque', 'Estoque'),
          cardapio && boss && s('/app/cardapio?aba=producao', 'Produção e impressão'),
        ]),
        ...area('Loja online', 'phone', [
          cardapio && s('/app/cardapio?aba=loja', 'Dados da loja'),
          cardapio && s('/app/cardapio?aba=bairros', 'Taxa de entrega'),
          cardapio && boss && s('/app/cardapio?aba=canais', 'iFood e outros apps'),
        ]),
        ...area('Clientes', 'users', [
          cardapio && boss && s('/app/clientes', 'Carteira'),
          cardapio && s('/app/fidelidade', 'Fidelidade'),
          cardapio && boss && s('/app/cardapio?aba=marketing', 'WhatsApp marketing'),
          has('trafego') && s('/app/trafego', 'Anúncios'),
        ]),
      ],
    },
    {
      items: [
        ...area('Lucro', 'chart', [
          gestao && s('/app/gestao?aba=dre', 'Resultado (DRE)'),
          gestao && s('/app/gestao?aba=indicadores', 'Indicadores'),
          gestao && s('/app/gestao?aba=canais', 'Lucro por canal'),
          gestao && s('/app/gestao?aba=margem', 'Margem dos produtos'),
          gestao && s('/app/gestao?aba=promocoes', 'Promoções e prejuízo'),
          gestao && s('/app/gestao?aba=gerente', 'Gerente de lucro'),
        ]),
        ...area('Financeiro', 'wallet', [
          gestao && s('/app/gestao', 'Resumo'),
          gestao && s('/app/gestao?aba=pagar', 'Contas a pagar'),
          gestao && s('/app/gestao?aba=receber', 'Contas a receber'),
          gestao && s('/app/gestao?aba=pessoas', 'Pessoas e folha'),
          gestao && s('/app/gestao?aba=contas', 'Plano de contas'),
          gestao && s('/app/gestao?aba=impostos', 'Impostos e taxas'),
          boss && s('/app/faturas', 'Faturas Restora360'),
        ]),
      ],
    },
  ];
}
