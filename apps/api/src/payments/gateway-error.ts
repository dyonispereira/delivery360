/** Erro devolvido por um gateway de pagamento, com mensagem que pode ser mostrada. status 503 = sem resposta. */
export class GatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
