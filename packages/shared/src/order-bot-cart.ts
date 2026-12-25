import { formatBRL } from './orders';

/**
 * Robô de pedidos: montar o pedido dentro da conversa do WhatsApp (regras puras, sem banco e sem IA).
 *
 * O robô entende "quero 2 x-burger sem cebola e uma coca" comparando com o cardápio. Só quando não entende
 * é que a IA ajuda a achar os itens. Preço, taxa e total saem sempre do servidor, nunca do texto nem da IA.
 */

/** Pedido parado na conversa por este tempo é esquecido. */
export const ORDER_BOT_DRAFT_MINUTES = 60;
/** Pix gerados e não pagos pelo mesmo número em 1 hora. Passou disso, o robô manda para o cardápio. */
export const ORDER_BOT_MAX_OPEN_PIX = 3;

export interface BotMenuGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: { id: string; name: string; priceCents: number }[];
}
export interface BotMenuProduct {
  id: string;
  name: string;
  /** "Pizzas": quem pede "pizza de calabresa" quer a Calabresa. */
  category?: string;
  /** Preço de hoje (com promoção). */
  priceCents: number;
  optionGroups: BotMenuGroup[];
}
export interface BotCartItem {
  productId: string;
  quantity: number;
  optionIds: string[];
  notes: string | null;
}
/** Item entendido no texto. Mais de um produto = o cliente ainda precisa dizer qual. */
export interface BotParsedItem {
  quantity: number;
  productIds: string[];
  /** "com bacon", "grande": procurados nos adicionais do produto. */
  extras: string[];
  notes: string | null;
}
export interface BotAddress {
  street: string | null;
  number: string | null;
  complement: string | null;
  reference: string | null;
  neighborhood: string | null;
  zoneId: string | null;
  city: string | null;
  lat: number | null;
  lng: number | null;
}
export interface BotDraft {
  items: BotCartItem[];
  /** Itens com mais de um produto possível, esperando o cliente escolher. */
  choices: BotParsedItem[];
  itemsDone: boolean;
  type: 'DELIVERY' | 'PICKUP' | null;
  /** Último endereço do cliente, oferecido antes de pedir outro. */
  saved: BotAddress | null;
  address: BotAddress | null;
  /** Bairros de mesmo nome (ou parecidos) para o cliente escolher pelo número. */
  zoneChoices: string[];
  name: string | null;
  document: string | null;
  requestKey: string;
  /** Total mostrado no resumo. Se mudar até o "sim", o robô mostra de novo antes de cobrar. */
  shownTotalCents: number | null;
}

export function newBotDraft(requestKey: string): BotDraft {
  return { items: [], choices: [], itemsDone: false, type: null, saved: null, address: null, zoneChoices: [], name: null, document: null, requestKey, shownTotalCents: null };
}

export function emptyBotAddress(): BotAddress {
  return { street: null, number: null, complement: null, reference: null, neighborhood: null, zoneId: null, city: null, lat: null, lng: null };
}

/** Sem acento, minúsculas e só letras e números ("X-Búrguer!" vira "x burguer"). */
export function botPlain(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const NUMBERS: Record<string, number> = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10 };
const QTY = `(?:\\d{1,2}|${Object.keys(NUMBERS).join('|')})`;
const LINK_WORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'o', 'a', 'os', 'as', 'no', 'na', 'e', 'com']);
const START = /^(?:oi+|ola|opa|bom dia|boa tarde|boa noite|eu|quero|queria|gostaria de|gostaria|vou querer|vou de|pedir|me ve|me manda|manda|adicionar?|coloca|colocar|acrescenta|acrescentar|bota|mais|tambem|por favor|pf|pfv|e)(?:\s+|$)/;
const END = /\s+(?:por favor|por gentileza|pf|pfv|pfvr|pra mim|para mim|ai|obrigad[oa]|tambem|so isso|so)$/;
const PICKUP = /\b(?:(?:para|pra|p)\s+)?(?:retirar|retirada|viagem|buscar|busco ai|vou buscar)(?:\s+(?:ai|no local|na loja|no balcao))?\b/;
const DELIVERY = /\b(?:(?:para|pra|p)\s+)?(?:entregar|entrega|delivery)(?:\s+em casa)?\b/;

const words = (plain: string) => plain.split(' ').filter((w) => w && !LINK_WORDS.has(w)).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));

/** O texto parece um pedido com itens ("quero 2...", "me vê uma...", "1 x-tudo"). */
export function looksLikeBotOrder(text: string): boolean {
  const t = botPlain(text);
  return new RegExp(`\\b(?:quero|queria|gostaria de|vou querer|me ve|manda|pedir|adiciona|coloca|acrescenta|mais)\\s+(?:mais\\s+)?${QTY}\\s+\\w|^${QTY}\\s+[a-z]`).test(t) && !/^(?:um|uma) (?:pergunta|duvida|informacao|momento|minuto)/.test(t) && !/\bfazer um pedido$/.test(t);
}

function strip(plain: string) {
  let t = ` ${plain} `.trim();
  for (let i = 0; i < 6; i++) {
    const next = t.replace(START, '').replace(END, '');
    if (next === t) break;
    t = next;
  }
  return t;
}

function quantityOf(t: string): { quantity: number; rest: string; restNoX: string } {
  const m = new RegExp(`^(${QTY})\\s+(.+)$`).exec(t);
  // "2x pizza" (o x colado no número).
  const x = /^(\d{1,2})x\s+(.+)$/.exec(t);
  if (x) return { quantity: Number(x[1]), rest: x[2], restNoX: x[2] };
  if (!m) return { quantity: 1, rest: t, restNoX: t };
  return { quantity: NUMBERS[m[1]] ?? Number(m[1]), rest: m[2], restNoX: m[2].replace(/^x\s+/, '') };
}

const optionsOf = (p: BotMenuProduct) => p.optionGroups.flatMap((g) => g.options);

/** Opção do produto que combina com o texto, só se for uma única. */
function optionFor(p: BotMenuProduct, text: string) {
  const want = words(botPlain(text));
  if (!want.length) return null;
  // "borda de catupiry": o nome da escolha (Borda) pode vir junto com o da opção.
  const all = p.optionGroups.flatMap((g) => g.options.map((o) => ({ o, w: words(botPlain(o.name)), g: words(botPlain(g.name)) })));
  const exact = all.filter((x) => x.w.length === want.length && want.every((w) => x.w.includes(w)));
  const list = exact.length ? exact : all.filter((x) => want.some((w) => x.w.includes(w)) && want.every((w) => x.w.includes(w) || x.g.includes(w)));
  return list.length === 1 ? list[0].o : null;
}

/** Produtos do cardápio que combinam com o texto. O nome completo ganha de nomes parecidos. */
export function matchBotProducts(text: string, menu: BotMenuProduct[]): { ids: string[]; extras: string[] } {
  const want = words(botPlain(text));
  if (!want.length) return { ids: [], extras: [] };
  const glued = want.join('');
  const found: { id: string; size: number; full: boolean; extra: string | null }[] = [];
  for (const p of menu) {
    const name = words(botPlain(p.name));
    if (name.join('') === glued) {
      found.push({ id: p.id, size: 99, full: true, extra: null });
      continue;
    }
    const category = words(botPlain(p.category ?? ''));
    const hit = want.filter((w) => name.includes(w));
    if (!hit.length) {
      // "2 pizzas", "pizza doce": serve qualquer produto da categoria, o cliente escolhe na lista.
      if (want.every((w) => category.includes(w))) found.push({ id: p.id, size: want.length, full: false, extra: null });
      continue;
    }
    const full = name.every((w) => want.includes(w));
    if (!full && !hit.some((w) => w.length >= 3)) continue;
    const left = want.filter((w) => !name.includes(w) && !category.includes(w)).join(' ');
    // Sobrou palavra: só vale se for uma opção do próprio produto ("pizza calabresa grande").
    if (left && !optionFor(p, left)) continue;
    found.push({ id: p.id, size: hit.length, full, extra: left || null });
  }
  const full = found.filter((f) => f.full);
  const best = full.length ? full.filter((f) => f.size === Math.max(...full.map((x) => x.size))) : found.filter((f) => f.size === Math.max(...found.map((x) => x.size)));
  const extras = best.length && best.every((b) => b.extra === best[0].extra) && best[0].extra ? [best[0].extra] : [];
  return { ids: best.map((b) => b.id), extras };
}

/** "quanto custa a portuguesa?", "tem coca?": os produtos perguntados. Vazio = não é essa pergunta. */
export function askedBotProducts(text: string, menu: BotMenuProduct[]): string[] {
  const m = /^(?:(?:oi+|ola|boa noite|boa tarde|bom dia) )?(?:quanto (?:custa|que custa|esta|ta|fica|sai|e)|qual (?:e )?(?:o )?(?:preco|valor)|(?:voces |vcs |vc |ai )?tem)\s+(.+)$/.exec(botPlain(text));
  return m ? matchBotProducts(m[1].replace(/^(?:um|uma) /, ''), menu).ids : [];
}

function parseSegment(seg: string, menu: BotMenuProduct[]): BotParsedItem | null {
  const clean = strip(seg);
  if (!clean) return null;
  const q = quantityOf(clean);
  if (q.quantity < 1 || q.quantity > 50) return null;
  for (const rest of [...new Set([q.rest, q.restNoX])]) {
    const whole = matchBotProducts(rest, menu);
    if (whole.ids.length) return { quantity: q.quantity, productIds: whole.ids, extras: whole.extras, notes: null };
    // "frango com catupiry sem cebola": o nome mais comprido que existe no cardápio; o resto é adicional ou observação.
    const parts = rest.split(/\s+(com|sem)\s+/);
    for (let k = parts.length - 2; k >= 1; k -= 2) {
      const head = matchBotProducts(parts.slice(0, k).join(' '), menu);
      if (!head.ids.length) continue;
      const extras = [...head.extras];
      const notes: string[] = [];
      for (let n = k; n < parts.length; n += 2) {
        if (parts[n] === 'sem') notes.push(`sem ${parts[n + 1]}`);
        else extras.push(...parts[n + 1].split(' e ').filter(Boolean));
      }
      return { quantity: q.quantity, productIds: head.ids, extras, notes: notes.join(', ') || null };
    }
  }
  return null;
}

export interface BotOrderText {
  items: BotParsedItem[];
  /** Pedaços que não batem com o cardápio. */
  missing: string[];
  type: 'DELIVERY' | 'PICKUP' | null;
}

/** Separa o texto em itens do cardápio. Tudo entendido = `missing` vazio. */
export function parseBotOrder(text: string, menu: BotMenuProduct[]): BotOrderText {
  const out: BotOrderText = { items: [], missing: [], type: null };
  const pieces = text
    .slice(0, 1000)
    .split(/[\n;,+]|\.\s/)
    .flatMap((p) => botPlain(p).split(new RegExp(`\\s+(?:e|mais)\\s+(?=${QTY}\\s)`)))
    .filter(Boolean);
  for (const raw of pieces) {
    let p = raw;
    const type = PICKUP.test(p) ? 'PICKUP' : DELIVERY.test(p) ? 'DELIVERY' : null;
    if (type) {
      out.type = type;
      p = p.replace(type === 'PICKUP' ? PICKUP : DELIVERY, ' ').replace(/\s+/g, ' ').trim();
    }
    if (!strip(p) || /^(?:oi+|ola|opa|bom dia|boa tarde|boa noite|por favor|obrigad[oa])$/.test(strip(p))) continue;
    const loose = /^(sem|com)\s+(.+)$/.exec(p);
    const last = out.items[out.items.length - 1];
    if (loose && last) {
      // "x-burger, sem cebola": vale para o item anterior.
      if (loose[1] === 'sem') last.notes = [last.notes, p].filter(Boolean).join(', ');
      else last.extras.push(...loose[2].split(' e '));
      continue;
    }
    const one = parseSegment(p, menu);
    if (one) {
      out.items.push(one);
      continue;
    }
    const halves = p.split(/\s+e\s+/).map((h) => ({ h, item: parseSegment(h, menu) }));
    if (halves.length > 1 && halves.every((h) => h.item)) out.items.push(...halves.map((h) => h.item!));
    else out.missing.push(strip(p));
  }
  return out;
}

/** Põe os adicionais pedidos no item. Devolve o que não existe neste produto (nada vira grátis por engano). */
export function botItemFor(p: BotMenuProduct, parsed: BotParsedItem): { item: BotCartItem; notFound: string[] } {
  const optionIds: string[] = [];
  const notFound: string[] = [];
  for (const e of parsed.extras) {
    const o = optionFor(p, e);
    const g = o && p.optionGroups.find((x) => x.options.includes(o));
    if (!o || !g || g.options.filter((x) => optionIds.includes(x.id)).length >= g.maxSelect) notFound.push(e);
    else if (!optionIds.includes(o.id)) optionIds.push(o.id);
  }
  // Escolha obrigatória com uma opção só: não precisa perguntar.
  for (const g of p.optionGroups) if (g.minSelect === 1 && g.options.length === 1 && !optionIds.includes(g.options[0].id)) optionIds.push(g.options[0].id);
  return { item: { productId: p.id, quantity: parsed.quantity, optionIds, notes: parsed.notes?.slice(0, 300) ?? null }, notFound };
}

/** Junta com um item igual que já está no pedido. */
export function addBotItem(items: BotCartItem[], item: BotCartItem): BotCartItem[] {
  const key = (i: BotCartItem) => `${i.productId}|${[...i.optionIds].sort().join(',')}|${i.notes ?? ''}`;
  const same = items.find((i) => key(i) === key(item));
  if (!same) return [...items, item];
  return items.map((i) => (i === same ? { ...i, quantity: Math.min(50, i.quantity + item.quantity) } : i));
}

/** Primeira escolha obrigatória que falta (tamanho, sabor...). */
export function missingBotGroup(items: BotCartItem[], menu: BotMenuProduct[]): { index: number; product: BotMenuProduct; group: BotMenuGroup } | null {
  for (const [index, i] of items.entries()) {
    const product = menu.find((p) => p.id === i.productId);
    const group = product?.optionGroups.find((g) => g.options.filter((o) => i.optionIds.includes(o.id)).length < g.minSelect);
    if (product && group) return { index, product, group };
  }
  return null;
}

/** Resposta a uma lista numerada: "1", "1 e 3" ou o nome. null = não entendi. */
export function pickBotOptions(text: string, names: string[], max = 1): number[] | null {
  const t = strip(botPlain(text));
  if (!t) return null;
  if (/^\d{1,2}(?:\s+(?:e\s+)?\d{1,2})*$/.test(t)) {
    const picked = [...new Set(t.match(/\d{1,2}/g)!.map((n) => Number(n) - 1))];
    return picked.length <= max && picked.every((i) => i >= 0 && i < names.length) ? picked : null;
  }
  const one = (piece: string) => {
    const want = words(piece);
    if (!want.length) return -1;
    const all = names.map((n, i) => ({ i, w: words(botPlain(n)) }));
    const exact = all.filter((x) => x.w.length === want.length && want.every((w) => x.w.includes(w)));
    const list = exact.length ? exact : all.filter((x) => want.every((w) => x.w.includes(w)));
    return list.length === 1 ? list[0].i : -1;
  };
  const whole = one(t);
  if (whole >= 0) return [whole];
  const many = text.split(/[,\n]| e /i).map((p) => one(botPlain(p)));
  return many.length > 1 && many.length <= max && many.every((i) => i >= 0) && new Set(many).size === many.length ? many : null;
}

/** "1 sim", "1 - confirmar", "2 mudar": o número da opção junto com a palavra dela. */
const optionWord = (text: string, n: 1 | 2) => botPlain(text).replace(new RegExp(`^${n} (?=[a-z])`), '');
/** Texto que só começa com um número, sem "quero"/"manda": pode ser item ("1 x-tudo"), mas também "45 B" ou "1 de Maio". */
export const isBareQuantity = (text: string) => /^\d/.test(botPlain(text));
const YES = '(?:s|sim|isso|isso mesmo|isso ai|ok|okay|certo|certinho|confirmo|confirma|confirmar|confirmado|pode|pode ser|pode sim|pode fechar|pode gerar|pode mandar|fechar|fechado|(?:ta|esta) (?:certo|certinho|tudo certo)|tudo certo|gerar pix|gerar o pix|o pix|positivo)';
/** Vale também a frase falada só com palavras de "sim": "sim, pode gerar o Pix, por favor". Qualquer outra palavra não confirma. */
export const isBotYes = (text: string) => new RegExp(`^(?:1|${YES}(?: ${YES})*(?: por favor| obrigad[oa])?)$`).test(optionWord(text, 1)) || /^\s*👍/u.test(text);
export const isBotNo = (text: string) => /^(?:2|n|nao|negativo|nao quero|outro|outro endereco|mudar|trocar|alterar)$/.test(optionWord(text, 2));
/** "só isso", "fechar", "não": terminou de escolher. */
export const isBotDone = (text: string) => /^(?:n|(?:nao )?(?:e )?(?:so isso|isso|so)(?: mesmo| ai)?(?: por enquanto)?(?: pode fechar)?(?: por favor| obrigad[oa])?|nao pode fechar(?: por favor| obrigad[oa])?|nao mais nada(?: obrigad[oa])?|nao|nao obrigad[oa]|so|so isso|so isso mesmo|e so isso|e so|isso|e isso|isso mesmo|fechar|fecha|fechar pedido|finalizar|finaliza|pronto|ok|pode fechar|nada mais|mais nada|por enquanto so|sem mais)$/.test(botPlain(text));
export const isBotCancel = (text: string) => /^(?:cancelar?|cancela o pedido|cancelar (?:o |meu )?pedido|desistir|desisti|desisto|deixa pra la|limpar|recomecar|nao quero mais)$/.test(botPlain(text));

/** "tirar a coca": tira o item do pedido. null = não é pedido para tirar. */
export function removeBotItem(text: string, items: BotCartItem[], menu: BotMenuProduct[]): { items: BotCartItem[]; removed: string | null } | null {
  const m = /^(?:tira|tirar|remove|remover|exclui|excluir)\s+(.+)$/.exec(botPlain(text));
  if (!m) return null;
  const { ids } = matchBotProducts(m[1].replace(new RegExp(`^${QTY}\\s+`), ''), menu.filter((p) => items.some((i) => i.productId === p.id)));
  if (ids.length !== 1) return { items, removed: null };
  return { items: items.filter((i) => i.productId !== ids[0]), removed: menu.find((p) => p.id === ids[0])!.name };
}

const COMPLEMENT = /\b(?:apto?|apartamento|ap|bloco|bl|casa|quadra|qd|lote|lt|fundos|sala|torre|condominio|cond|edificio|ed|sobrado|kitnet)\b\.?\s*.*$/i;

/** Rua, número, complemento e referência de um endereço escrito numa linha só. O resumo mostra tudo antes de cobrar. */
export function parseBotAddress(text: string): Pick<BotAddress, 'street' | 'number' | 'complement' | 'reference' | 'neighborhood'> {
  const parts = text.replace(/\bCEP\b:?/gi, '').replace(/\b\d{5}-?\d{3}\b/g, '').split(/[,\n;]| - /).map((p) => p.trim()).filter(Boolean);
  const out = { street: null as string | null, number: null as string | null, complement: null as string | null, reference: null as string | null, neighborhood: null as string | null };
  if (!parts.length) return out;
  const complements: string[] = [];
  let first = parts.shift()!;
  const inFirst = first.search(COMPLEMENT);
  if (inFirst > 3) {
    complements.push(first.slice(inFirst).trim());
    first = first.slice(0, inFirst).trim();
  }
  const isNumber = (p: string) => /^(?:n[º°o.]*\s*|n[uú]mero\s*)?(\d{1,6}\s?[a-z]?|s\/?n)$/i.exec(p)?.[1] ?? null;
  const at = parts.findIndex((p) => isNumber(p));
  if (at >= 0) {
    out.number = isNumber(parts[at])!;
    parts.splice(at, 1);
  } else {
    // "Rua 15 de Novembro 300 Centro": o último número é o da casa; o que vem depois é o bairro.
    const m = /^(.*\D)\s(?:n[º°o.]*\s*|n[uú]mero\s*)?(\d{1,6}[a-z]?|s\/n)(?:\s+(\D+))?$/i.exec(first);
    if (m && botPlain(m[1]).split(' ').length >= 2) {
      first = m[1].trim();
      out.number = m[2];
      if (m[3]) out.neighborhood = m[3].trim();
    }
  }
  out.street = first.replace(/[,\s-]+$/, '').slice(0, 120) || null;
  const rest: string[] = [];
  for (const p of parts) {
    if (/^(?:perto|pr[oó]ximo|ao lado|em frente|atr[aá]s|esquina|refer[eê]ncia|ref\b|port[aã]o|casa d[ea] )/i.test(p)) out.reference = [out.reference, p].filter(Boolean).join(', ').slice(0, 120);
    else if (new RegExp(`^(?:${COMPLEMENT.source})`, 'i').test(p)) complements.push(p);
    else rest.push(p);
  }
  if (rest.length) {
    out.neighborhood = (out.neighborhood ?? rest.shift()!).replace(/^bairro\s+/i, '').slice(0, 80);
  }
  out.complement = complements.join(', ').slice(0, 80) || null;
  if (out.street && (!/[a-zà-ú]{2}/i.test(out.street) || out.street.length < 3)) out.street = null;
  return out;
}

const zonePlain = (s: string) => botPlain(s).replace(/\b(?:jd|jdm|jard)\b/g, 'jardim').replace(/\bvl\b/g, 'vila').replace(/\b(?:pq|parq)\b/g, 'parque').replace(/\b(?:res|resid)\b/g, 'residencial').replace(/\bsta\b/g, 'santa').replace(/\bsto\b/g, 'santo');

/** Bairros da lista citados no texto (o nome mais comprido ganha: "Jardim Glória 2" antes de "Glória"). */
export function matchBotZones<Z extends { id: string; name: string }>(text: string | null, zones: Z[]): Z[] {
  const t = ` ${zonePlain(text ?? '')} `;
  if (!t.trim()) return [];
  const inside = zones.map((z) => ({ z, n: zonePlain(z.name) })).filter((x) => x.n && t.includes(` ${x.n} `));
  const size = Math.max(0, ...inside.map((x) => x.n.length));
  if (inside.length) return inside.filter((x) => x.n.length === size).map((x) => x.z);
  // Só um pedaço do nome ("glória" para "Jardim Glória").
  const want = words(t.trim()).filter((w) => w !== 'bairro');
  if (!want.length || want.length > 4) return [];
  return zones.filter((z) => want.every((w) => words(zonePlain(z.name)).includes(w)));
}

/** Nome do cliente ("me chamo Ana Souza" vira "Ana Souza"). */
export function parseBotName(text: string): string | null {
  const name = text.trim().replace(/^(?:meu nome (?:é|e)|me chamo|(?:eu )?sou (?:o|a)?|aqui (?:é|e) (?:o|a)?|nome:?|é (?:o|a)?)\s+/i, '').replace(/[.!]+$/, '').trim();
  return name.length >= 2 && name.length <= 80 && /^[\p{L} .'-]+$/u.test(name) && name.split(/\s+/).length <= 6 ? name : null;
}

/** Tira números longos (CPF, telefone, cartão) antes de mandar o texto para a IA. */
export const maskBotNumbers = (text: string) => text.replace(/\d(?:[\d.\-/ ]*\d){7,}/g, '[número]');

export function botItemTotal(i: BotCartItem, menu: BotMenuProduct[]): number {
  const p = menu.find((x) => x.id === i.productId);
  if (!p) return 0;
  return (p.priceCents + optionsOf(p).filter((o) => i.optionIds.includes(o.id)).reduce((s, o) => s + o.priceCents, 0)) * i.quantity;
}

/** "• 2x X-Burger (Bacon, sem cebola): R$ 51,80", uma linha por item. */
export function botCartLines(items: BotCartItem[], menu: BotMenuProduct[]): string {
  return items
    .map((i) => {
      const p = menu.find((x) => x.id === i.productId);
      const detail = [...(p ? optionsOf(p).filter((o) => i.optionIds.includes(o.id)).map((o) => o.name) : []), i.notes].filter(Boolean).join(', ');
      return `• ${i.quantity}x ${p?.name ?? 'Item'}${detail ? ` (${detail})` : ''}: ${formatBRL(botItemTotal(i, menu))}`;
    })
    .join('\n');
}

export function botAddressText(a: BotAddress): string {
  return [`${a.street}, ${a.number}`, a.complement, a.neighborhood, a.reference].filter(Boolean).join(', ');
}

export const botNumbered = (names: string[]) => names.map((n, i) => `*${i + 1}* ${n}`).join('\n');

/** Pedido que a IA devolveu em JSON. Só aceita itens que existem na lista enviada. */
export function readBotAi(raw: string, menu: BotMenuProduct[]): (BotOrderText & { answer: string | null }) | null {
  const json = /\{[\s\S]*\}/.exec(raw)?.[0];
  if (!json) return raw.trim() && !/[{}]/.test(raw) ? { items: [], missing: [], type: null, answer: raw.trim() } : null;
  let data: { itens?: unknown; nao_achei?: unknown; tipo?: unknown; resposta?: unknown };
  try {
    data = JSON.parse(json) as typeof data;
  } catch {
    return null;
  }
  const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().slice(0, 80)).slice(0, 10) : []);
  const items: BotParsedItem[] = [];
  for (const i of Array.isArray(data.itens) ? (data.itens as Record<string, unknown>[]).slice(0, 20) : []) {
    const p = menu[Number(i?.n) - 1];
    const quantity = i?.q == null ? 1 : Number(i.q);
    if (!p || !Number.isInteger(quantity) || quantity < 1 || quantity > 50) continue;
    items.push({ quantity, productIds: [p.id], extras: texts(i.extras), notes: typeof i.obs === 'string' && i.obs.trim() ? i.obs.trim().slice(0, 300) : null });
  }
  return {
    items,
    missing: texts(data.nao_achei),
    type: data.tipo === 'entrega' ? 'DELIVERY' : data.tipo === 'retirada' ? 'PICKUP' : null,
    answer: typeof data.resposta === 'string' && data.resposta.trim() ? data.resposta.trim().slice(0, 900) : null,
  };
}
