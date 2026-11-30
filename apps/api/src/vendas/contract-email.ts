const FROM = 'Restora360 <contato@restora360.com.br>';

export async function sendContractEmail(to: string, pdf: Uint8Array, contractId: string) {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) return { ok: false as const, reason: 'not_configured' as const };

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `sales-contract/${contractId}`,
    },
    body: JSON.stringify({
      from: FROM,
      to: [to],
      subject: 'Seu contrato assinado · Restora360',
      text: 'Olá! Segue em anexo a sua via do contrato assinado com a Restora360.',
      attachments: [{ filename: 'contrato-restora360.pdf', content: Buffer.from(pdf).toString('base64') }],
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (response.ok) return { ok: true as const };

  // Retain the HTTP status for diagnosis without logging provider text or customer data.
  await response.body?.cancel().catch(() => undefined);
  return { ok: false as const, reason: 'rejected' as const, status: response.status };
}
