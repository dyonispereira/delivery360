/**
 * GPS do app do motoboy: navegador de dentro de outro app (WhatsApp, Instagram, Facebook) costuma
 * bloquear a localização; o motoboy precisa abrir o link no Safari (iPhone) ou no Chrome (Android).
 */

export type InAppBrowser = 'WhatsApp' | 'Instagram' | 'Facebook' | null;
export type Platform = 'ios' | 'android' | 'other';

/** Qual app abriu a página por dentro (pelo "user agent"); null = navegador comum. */
export function inAppBrowser(ua: string): InAppBrowser {
  if (/WhatsApp/i.test(ua)) return 'WhatsApp';
  if (/Instagram/i.test(ua)) return 'Instagram';
  if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(ua)) return 'Facebook';
  return null;
}

export function platformOf(ua: string, maxTouchPoints = 0): Platform {
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'other';
}

/** Passo a passo para sair do navegador do app e abrir no navegador do celular. */
export function openOutsideSteps(app: Exclude<InAppBrowser, null>, platform: Platform): string[] {
  const browser = platform === 'ios' ? 'Safari' : 'Chrome';
  if (platform === 'ios') {
    return [
      `Toque em "Copiar link" aqui embaixo.`,
      `Feche o ${app} e abra o ${browser}.`,
      'Cole o link na barra de endereço e abra.',
      `Ou: no ${app}, toque nos três pontinhos (⋯) ou no ícone de compartilhar e escolha "Abrir no ${browser}".`,
    ];
  }
  return [
    `Toque nos três pontinhos (⋮) no canto de cima e escolha "Abrir no ${browser}".`,
    `Se não aparecer, toque em "Copiar link", abra o ${browser} e cole o link.`,
  ];
}

/** Como liberar a localização que foi bloqueada, conforme o celular. */
export function unblockLocationSteps(platform: Platform): string[] {
  if (platform === 'ios') {
    return [
      'Abra os Ajustes do iPhone > Privacidade e Segurança > Serviços de Localização e deixe ligado.',
      'Ainda nos Ajustes: Safari > Localização > "Perguntar" ou "Permitir".',
      'Volte ao app, toque em "aA" na barra de endereço > Ajustes do Site > Localização > Permitir.',
      'Toque em "Tentar de novo".',
    ];
  }
  if (platform === 'android') {
    return [
      'Puxe a barra de cima do celular e ligue a Localização.',
      'No Chrome, toque no cadeado ao lado do endereço > Permissões > Localização > Permitir.',
      'Toque em "Tentar de novo".',
    ];
  }
  return ['Libere a localização nas configurações do navegador para este site e toque em "Tentar de novo".'];
}
