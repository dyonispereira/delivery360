'use client';

import { useEffect, useState } from 'react';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { paymentProviderLabel, type PaymentProviderChoice } from '@delivery360/shared';
import { api } from '@/lib/api';

interface AccountStatus {
  connected: boolean;
  /** Escolha feita no fechamento da venda: asaas | mercadopago. */
  preferredProvider?: string | null;
  mercadoPagoAvailable?: boolean;
  provider: string | null;
  sandbox: boolean;
  apiKeyLast4: string | null;
  accountName: string | null;
  webhookActive: boolean;
  connectedAt: string | null;
  testPixAvailable: boolean;
  webhookUrlConfigured: boolean;
  /** Comissão da Restora360 por venda online (o Asaas separa na hora). */
  commission?: { active: boolean; label: string };
  /** O Asaas recusou o split na última venda: a comissão vai para a fatura mensal até habilitar. */
  pixBlockedAt?: string | null;
  accessDeniedAt?: string | null;
  splitBlocked?: { at: string; message: string | null } | null;
}

/**
 * Pix e cartão pelo site com a conta Asaas do próprio restaurante: o dinheiro cai direto nela.
 * Conecta: o dono, ou a nossa equipe pelo admin (`team`, com o `tenantId` do restaurante), que entrega a conta pronta.
 */
export function PaymentAccount({ canConnect, tenantId, team = false }: { canConnect: boolean; tenantId?: string; team?: boolean }) {
  const tenant = tenantId ?? true;
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [sandbox, setSandbox] = useState(false);
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState<PaymentProviderChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AccountStatus>('/cardapio/payments/account', { tenant })
      .then(setStatus)
      .catch((e) => setError(e.message));
  }, [tenant]);

  async function run(fn: () => Promise<AccountStatus>) {
    setBusy(true);
    setError(null);
    try {
      setStatus(await fn());
      setEditing(false);
      setApiKey('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro.');
    } finally {
      setBusy(false);
    }
  }

  if (!status) return error ? <ErrorBox message={error} /> : <Spinner />;
  const showForm = canConnect && (!status.connected || editing);
  const isMp = status.provider === 'mercadopago';
  const gateway = isMp ? 'Mercado Pago' : 'Asaas';
  const provider: PaymentProviderChoice = chosen ?? (status.provider === 'mercadopago' || (!status.connected && status.preferredProvider === 'mercadopago') ? 'mercadopago' : 'asaas');

  return (
    <div className="card max-w-5xl space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 max-md:basis-full">
          <h2 className="font-semibold">Pagamento online (Pix e cartão)</h2>
          <p className="text-sm text-zinc-500">
            O cliente paga o Pix pelo QR Code ou copia e cola, ou digita o cartão de crédito na própria loja (checkout transparente, sem sair do site). O pedido entra sozinho quando o pagamento
            é confirmado. O dinheiro cai direto na sua conta (Asaas ou Mercado Pago), e a taxa dela entra no financeiro em 2.3. Para oferecer cartão, marque também
            &quot;Cartão de crédito (online)&quot; nas formas de pagamento da loja.
          </p>
        </div>
        {status.connected && status.accessDeniedAt ? (
          <Badge tone="red">{gateway} sem acesso</Badge>
        ) : status.connected ? (
          <Badge tone="green">{gateway} conectado{status.sandbox ? ' (sandbox)' : ''}</Badge>
        ) : (
          <Badge tone="amber">Não conectado</Badge>
        )}
      </div>

      {status.connected && (
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-zinc-500">Conta {gateway}</dt>
            <dd className="font-medium">{status.accountName ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">{isMp ? 'Acesso' : 'Chave da API'}</dt>
            <dd className="font-mono">•••• {status.apiKeyLast4}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">Aviso de pagamento</dt>
            <dd className="font-medium">{status.webhookActive ? 'Ativo' : 'Inativo'}</dd>
          </div>
        </dl>
      )}

      {!status.connected && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {status.testPixAvailable
            ? 'Sem conta conectada, a loja usa um Pix de teste, que não recebe dinheiro de verdade.'
            : 'Sem conta conectada, a loja não oferece Pix nem cartão pelo site, só pagamento na entrega.'}
        </p>
      )}

      {status.connected && status.commission?.active && (
        <p className="rounded-lg bg-zinc-50 p-3 text-sm text-zinc-700">
          Comissão da Restora360: <strong>{status.commission.label}</strong> por venda paga pelo site. O {gateway} separa esse valor na hora e o resto cai na sua conta. No
          financeiro, a venda entra pelo valor que o cliente pagou e a comissão aparece em 2.6 Taxa da plataforma.
        </p>
      )}

      {status.connected && status.pixBlockedAt && (
        <div className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
          <strong>Os clientes não estão conseguindo pagar com Pix.</strong> O Mercado Pago recusou porque falta chave Pix ou a verificação de identidade na
          conta da loja. Abra o aplicativo do Mercado Pago, cadastre a chave Pix e termine a verificação. Este aviso some no próximo Pix que der certo.
        </div>
      )}

      {status.connected && status.accessDeniedAt && (
        <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
          <strong>Pix e cartão pelo site estão parados.</strong> O {gateway} não aceita mais o acesso desta loja desde{' '}
          {new Date(status.accessDeniedAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}. Clique em
          &quot;Trocar conta&quot; e conecte de novo a mesma conta. Este aviso some quando o acesso voltar.
        </div>
      )}

      {status.connected && isMp && status.splitBlocked && (
        <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <strong>O Mercado Pago não separou a comissão na última venda.</strong> As vendas pelo site continuam normais e a comissão da Restora360 vai
          para a fatura mensal. Nossa equipe confere a conexão.
        </div>
      )}

      {status.connected && !isMp && status.splitBlocked && (
        <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <strong>O split está desabilitado nesta conta Asaas.</strong> As vendas pelo site continuam normais, mas a comissão da Restora360 não
          sai sozinha e vai para a fatura mensal. Para corrigir: no Asaas, abra Integrações &gt; Segurança, clique em &quot;Habilitar Split&quot; e
          confirme com o código do SMS. Este aviso some na próxima venda com o split aceito. Último aviso:{' '}
          {new Date(status.splitBlocked.at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}.
        </div>
      )}

      {!status.webhookUrlConfigured && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">O endereço público da API não está configurado. Fale com a Restora360 antes de conectar.</p>
      )}

      <ErrorBox message={error} />

      {!status.connected && status.preferredProvider && (
        <p className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900">
          Escolha no fechamento da venda: receber pelo <strong>{paymentProviderLabel(status.preferredProvider)}</strong>.
        </p>
      )}

      {showForm && (
        <div className="flex gap-2" role="group" aria-label="Por onde receber">
          {(['asaas', 'mercadopago'] as const).map((p) => (
            <button key={p} type="button" aria-pressed={provider === p} onClick={() => setChosen(p)}
              className={`rounded-lg border px-3 py-2 text-sm font-medium ${provider === p ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 bg-white text-zinc-700'}`}>
              {paymentProviderLabel(p)}
            </button>
          ))}
        </div>
      )}

      {showForm && provider === 'mercadopago' && (
        <MercadoPagoConnect available={!!status.mercadoPagoAvailable} tenant={tenant} team={team} onCancel={editing ? () => setEditing(false) : undefined} />
      )}

      {showForm && provider === 'asaas' && (
        <form
          className="space-y-3 rounded-xl border border-zinc-200 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (apiKey.trim().length < 20) return setError('Cole a chave da API do Asaas.');
            void run(() => api<AccountStatus>('/cardapio/payments/account/asaas', { method: 'PUT', body: { apiKey: apiKey.trim(), sandbox }, tenant }));
          }}
        >
          <AsaasGuide team={team} />
          <label className="block text-sm">
            Chave da API do Asaas
            <input
              className="input mt-1 font-mono"
              type="password"
              autoComplete="off"
              placeholder="$aact_..."
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} />
            É uma chave de teste (sandbox do Asaas)
          </label>
          <div className="flex gap-2">
            <button className="btn-primary" disabled={busy}>
              {busy ? 'Conferindo com o Asaas...' : status.connected && !isMp ? 'Trocar chave' : 'Conectar Asaas'}
            </button>
            {editing && (
              <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>
                Cancelar
              </button>
            )}
          </div>
          <p className="text-xs text-zinc-500">A chave fica guardada cifrada e não aparece de novo, nem para a equipe Restora360.</p>
        </form>
      )}

      {status.connected && canConnect && !editing && (
        <div className="flex gap-4 text-sm">
          <button className="text-[var(--brand)]" onClick={() => { setChosen(null); setEditing(true); }}>
            Trocar conta
          </button>
          <button
            className="text-red-600"
            disabled={busy}
            onClick={() => {
              if (window.confirm('Desconectar a conta de pagamento? A loja deixa de receber Pix e cartão pelo site até você conectar de novo.')) {
                void run(() => api<AccountStatus>('/cardapio/payments/account', { method: 'DELETE', tenant }));
              }
            }}
          >
            Desconectar
          </button>
        </div>
      )}
      {!canConnect && <p className="text-xs text-zinc-500">Só o dono da loja conecta ou troca a conta de pagamento.</p>}
      {!status.connected && !team && (
        <p className="text-sm text-zinc-600">
          Prefere não mexer nisso? A equipe Restora360 faz a configuração para você e entrega a loja pronta para receber. É só falar com o seu
          consultor.
        </p>
      )}
    </div>
  );
}

/** Mercado Pago: não tem chave para colar. O dono entra na conta dele e autoriza; a equipe pode mandar o link para ele. */
function MercadoPagoConnect({ available, tenant, team, onCancel }: { available: boolean; tenant: string | true; team: boolean; onCancel?: () => void }) {
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setLink((await api<{ url: string }>('/cardapio/payments/account/mercadopago/link', { method: 'POST', tenant })).url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 p-4 text-sm">
      <ol className="list-decimal space-y-1 pl-5 text-zinc-700">
        <li>O restaurante precisa ter conta no Mercado Pago, no CNPJ dele, com a identidade verificada e uma <strong>chave Pix cadastrada</strong>. Ao autorizar, criamos um Pix de teste de R$ 1,00 e cancelamos na hora.</li>
        <li>{team ? 'Gere o link e mande só para o dono. Ele entra na conta do Mercado Pago e toca em autorizar.' : 'Gere o link, entre na sua conta do Mercado Pago e toque em autorizar.'}</li>
        <li>Volte aqui, atualize a página e faça um pedido de teste com Pix de R$ 1.</li>
      </ol>
      <ErrorBox message={error} />
      {!available && <p className="rounded-lg bg-amber-50 p-3 text-amber-900">O Mercado Pago ainda está sendo configurado pela Restora360. Em breve dá para conectar por aqui.</p>}
      {link && (
        <div className="flex flex-wrap gap-2">
          <a className="btn-primary" href={link} target="_blank" rel="noreferrer">Abrir Mercado Pago</a>
          <button type="button" className="btn-ghost" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); } catch { window.prompt('Copie o link:', link); } }}>
            {copied ? 'Link copiado!' : 'Copiar link'}
          </button>
        </div>
      )}
      <div className="flex gap-2">
        {!link && <button type="button" className="btn-primary" disabled={busy || !available} onClick={generate}>{busy ? 'Gerando...' : 'Gerar link de conexão'}</button>}
        {onCancel && <button type="button" className="btn-ghost" onClick={onCancel}>Cancelar</button>}
      </div>
      {link && <p className="text-xs text-zinc-500">O link vale 24 horas e só uma vez. Quem abrir e autorizar passa a receber as vendas da loja: mande só para o dono.</p>}
    </div>
  );
}

/** Passo a passo para abrir a conta Asaas e gerar a chave. Na visão da equipe, lembra o que pedir ao dono. */
function AsaasGuide({ team }: { team: boolean }) {
  return (
    <details className="rounded-lg bg-zinc-50 p-3 text-sm text-zinc-700" open>
      <summary className="cursor-pointer font-medium">{team ? 'Passo a passo da implantação' : 'Passo a passo'}</summary>
      <ol className="mt-2 list-decimal space-y-1 pl-5">
        <li>
          Abra a conta em <strong>asaas.com</strong> com o CNPJ e o e-mail do restaurante (a conta é do restaurante, o dinheiro cai nela).
          {team && ' Peça ao dono: documento com foto do responsável, a selfie que o Asaas pede no celular e os dados bancários para saque.'}
        </li>
        <li>Espere o Asaas aprovar a conta (análise dos documentos).</li>
        <li>
          Cadastre uma chave Pix em <strong>Pix &gt; Minhas chaves</strong>. É obrigatório: sem chave Pix ativa a conta não é conectada, porque o cliente
          ficaria sem o QR Code do Pix.
        </li>
        <li>
          Gere a chave em <strong>Integrações &gt; Chaves de API</strong> e cole aqui embaixo. A gente confere com o Asaas e liga o aviso de pagamento sozinho.
        </li>
        <li>Faça um pedido de teste na loja com Pix de R$ 1 para conferir.</li>
      </ol>
    </details>
  );
}
