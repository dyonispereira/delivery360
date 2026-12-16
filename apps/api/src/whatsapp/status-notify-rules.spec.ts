import { MAX_NOTIFY_ATTEMPTS, NOTIFY_NOTES, afterFailure, skipReason } from './status-notify-rules';

const t = (m: number) => new Date(Date.UTC(2026, 11, 16, 12, m));

describe('aviso de etapa no WhatsApp do cliente', () => {
  it('envia a etapa atual uma vez', () => {
    expect(skipReason({ createdAt: t(5), latestAt: t(5), alreadySent: false, hasNumber: true })).toBeNull();
  });

  it('pula etapa antiga quando o pedido já avançou', () => {
    expect(skipReason({ createdAt: t(1), latestAt: t(5), alreadySent: false, hasNumber: true })).toBe(NOTIFY_NOTES.OUTDATED);
  });

  it('não repete a mesma etapa (voltou e avançou de novo, ou reprocessamento)', () => {
    expect(skipReason({ createdAt: t(5), latestAt: t(5), alreadySent: true, hasNumber: true })).toBe(NOTIFY_NOTES.DUPLICATE);
  });

  it('sem celular válido não envia', () => {
    expect(skipReason({ createdAt: t(5), latestAt: t(5), alreadySent: false, hasNumber: false })).toBe(NOTIFY_NOTES.NO_NUMBER);
  });

  it('tenta de novo até o limite', () => {
    expect(afterFailure(0)).toBe('RETRY');
    expect(afterFailure(MAX_NOTIFY_ATTEMPTS - 2)).toBe('RETRY');
    expect(afterFailure(MAX_NOTIFY_ATTEMPTS - 1)).toBe('GIVE_UP');
  });
});
