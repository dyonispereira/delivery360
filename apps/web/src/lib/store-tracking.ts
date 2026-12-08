/**
 * Meta Pixel e Google Analytics 4 da loja online do restaurante.
 * Só carrega se o dono preencheu os IDs (Cardápio > Loja online). Sem IDs, nada sai do navegador.
 */

type Fbq = ((...args: unknown[]) => void) & { callMethod?: (...a: unknown[]) => void; queue?: unknown[]; loaded?: boolean; version?: string; push?: unknown };
declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

export interface StoreTracking {
  metaPixelId: string | null;
  gaMeasurementId: string | null;
}

let active: StoreTracking = { metaPixelId: null, gaMeasurementId: null };

const PIXEL = /^\d{10,20}$/;
const GA = /^G-[A-Z0-9]{4,15}$/;

function addScript(src: string) {
  if (document.querySelector(`script[src="${src}"]`)) return;
  const s = document.createElement('script');
  s.async = true;
  s.src = src;
  document.head.appendChild(s);
}

/** Liga o Pixel e o Analytics desta loja (uma vez por página). */
export function loadTracking(t: StoreTracking | null | undefined) {
  if (typeof window === 'undefined' || !t) return;
  const pixel = t.metaPixelId && PIXEL.test(t.metaPixelId) ? t.metaPixelId : null;
  const ga = t.gaMeasurementId && GA.test(t.gaMeasurementId) ? t.gaMeasurementId : null;
  if (pixel && active.metaPixelId !== pixel) {
    if (!window.fbq) {
      // Código padrão do Meta Pixel, sem o <script> inline.
      const fbq: Fbq = function (...args: unknown[]) {
        if (fbq.callMethod) fbq.callMethod(...args);
        else fbq.queue!.push(args);
      } as Fbq;
      fbq.push = fbq;
      fbq.loaded = true;
      fbq.version = '2.0';
      fbq.queue = [];
      window.fbq = fbq;
      window._fbq = fbq;
      addScript('https://connect.facebook.net/en_US/fbevents.js');
    }
    window.fbq('init', pixel);
    window.fbq('track', 'PageView');
  }
  if (ga && active.gaMeasurementId !== ga) {
    window.dataLayer = window.dataLayer ?? [];
    if (!window.gtag) {
      window.gtag = function gtag() {
        // eslint-disable-next-line prefer-rest-params
        window.dataLayer!.push(arguments);
      };
      window.gtag('js', new Date());
      addScript(`https://www.googletagmanager.com/gtag/js?id=${ga}`);
    }
    window.gtag('config', ga);
  }
  active = { metaPixelId: pixel, gaMeasurementId: ga };
}

export interface TrackItem {
  id: string;
  name: string;
  priceCents: number;
  quantity: number;
}

const META_EVENT = { view_item: 'ViewContent', add_to_cart: 'AddToCart', begin_checkout: 'InitiateCheckout', purchase: 'Purchase' } as const;

/** Evento de venda: ver produto, pôr no carrinho, abrir o carrinho e pedido feito. Valor em reais (BRL). */
export function trackEvent(event: keyof typeof META_EVENT, data: { valueCents: number; items: TrackItem[]; orderId?: string }) {
  if (typeof window === 'undefined') return;
  const value = Math.round(data.valueCents) / 100;
  try {
    if (active.metaPixelId && window.fbq) {
      window.fbq(
        'track',
        META_EVENT[event],
        { value, currency: 'BRL', content_type: 'product', content_ids: data.items.map((i) => i.id), num_items: data.items.reduce((s, i) => s + i.quantity, 0) },
        // Mesmo pedido não conta duas vezes no Meta.
        data.orderId ? { eventID: `pedido-${data.orderId}` } : undefined,
      );
    }
    if (active.gaMeasurementId && window.gtag) {
      window.gtag('event', event, {
        currency: 'BRL',
        value,
        ...(data.orderId ? { transaction_id: data.orderId } : {}),
        items: data.items.map((i) => ({ item_id: i.id, item_name: i.name, price: i.priceCents / 100, quantity: i.quantity })),
      });
    }
  } catch {
    // Bloqueador de anúncio ou script fora do ar: a loja segue normal.
  }
}
