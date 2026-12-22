/** Erro devolvido por um gateway de pagamento, com mensagem que pode ser mostrada. status 503 = sem resposta. */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Texto original do gateway, só para o registro (não mostrar ao cliente). */
    readonly detail?: string,
  ) {
    super(message);
  }
}
