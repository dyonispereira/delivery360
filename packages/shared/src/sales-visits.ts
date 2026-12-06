export const VISIT_OUTCOMES = {
  ORCAMENTO_ENTREGUE: 'Ficou com o orçamento',
  ORCAMENTO_SOLICITADO: 'Pediu orçamento',
  VAI_CONTRATAR: 'Informou que vai contratar',
  NAO_VAI_CONTRATAR: 'Informou que não vai contratar',
  VAI_ANALISAR: 'Vai analisar a proposta',
  DECISOR_AUSENTE: 'Responsável pela decisão ausente',
  CONSULTAR_SOCIO: 'Vai consultar o sócio ou responsável',
  DEMONSTRACAO_REALIZADA: 'Demonstração realizada',
  DEMONSTRACAO_SOLICITADA: 'Pediu nova demonstração',
  NEGOCIANDO_CONDICOES: 'Quer negociar valores ou condições',
  SEM_ORCAMENTO: 'Sem orçamento no momento',
  USA_CONCORRENTE: 'Já usa outro sistema',
  RETORNO_AGENDADO: 'Retorno agendado',
  SEM_ATENDIMENTO: 'Estabelecimento fechado ou sem atendimento',
  OUTRO: 'Outro resultado',
} as const;

export type VisitOutcome = keyof typeof VISIT_OUTCOMES;
