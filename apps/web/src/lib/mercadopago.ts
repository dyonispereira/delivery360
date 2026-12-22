'use client';

/** Biblioteca oficial do Mercado Pago: troca o cartão por um token no navegador, sem o número passar pelo nosso servidor. */
interface MpSdk {
  getPaymentMethods(q: { bin: string }): Promise<{ results?: { id: string; payment_type_id?: string }[] }>;
  createCardToken(card: Record<string, string>): Promise<{ id?: string }>;
}
type MpConstructor = new (publicKey: string, options?: { locale: string }) => MpSdk;

const SRC = 'https://sdk.mercadopago.com/js/v2';
let loading: Promise<MpConstructor> | null = null;

function loadSdk() {
  const ready = () => (window as unknown as { MercadoPago?: MpConstructor }).MercadoPago;
  loading ??= new Promise<MpConstructor>((resolve, reject) => {
    const done = ready();
    if (done) return resolve(done);
    const s = document.createElement('script');
    s.src = SRC;
    s.async = true;
    s.onload = () => {
      const sdk = ready();
      if (sdk) resolve(sdk);
      else reject(new Error());
    };
    s.onerror = () => reject(new Error());
    document.head.appendChild(s);
  }).catch(() => {
    loading = null; // deixa tentar de novo
    throw new Error('Não foi possível abrir o pagamento do Mercado Pago. Confira a internet e tente de novo.');
  });
  return loading;
}

export async function mercadoPagoCardToken(
  publicKey: string,
  card: { number: string; holderName: string; expiryMonth: string; expiryYear: string; ccv: string; document?: string },
) {
  const Sdk = await loadSdk();
  const mp = new Sdk(publicKey, { locale: 'pt-BR' });
  try {
    const methods = (await mp.getPaymentMethods({ bin: card.number.slice(0, 8) })).results ?? [];
    const method = methods.find((m) => m.payment_type_id === 'credit_card') ?? methods[0];
    const doc = card.document?.replace(/\D/g, '');
    const token = await mp.createCardToken({
      cardNumber: card.number,
      cardholderName: card.holderName,
      cardExpirationMonth: card.expiryMonth,
      cardExpirationYear: card.expiryYear,
      securityCode: card.ccv,
      ...(doc ? { identificationType: doc.length === 14 ? 'CNPJ' : 'CPF', identificationNumber: doc } : {}),
    });
    if (!method || !token.id) throw new Error();
    return { cardToken: token.id, paymentMethodId: method.id };
  } catch {
    throw new Error('Não foi possível validar o cartão. Confira os dados ou use outro cartão.');
  }
}
