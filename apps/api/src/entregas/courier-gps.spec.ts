import { inAppBrowser, openOutsideSteps, platformOf, unblockLocationSteps } from '@delivery360/shared';

const IPHONE_WHATSAPP = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/24.10.80';
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID_INSTAGRAM = 'Mozilla/5.0 (Linux; Android 14; SM-A145M) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36 Instagram 330.0.0.40.92 Android';
const ANDROID_FACEBOOK = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/450.0.0.42.109;]';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';

describe('GPS do app do motoboy', () => {
  it('reconhece o navegador de dentro do WhatsApp, Instagram e Facebook', () => {
    expect(inAppBrowser(IPHONE_WHATSAPP)).toBe('WhatsApp');
    expect(inAppBrowser(ANDROID_INSTAGRAM)).toBe('Instagram');
    expect(inAppBrowser(ANDROID_FACEBOOK)).toBe('Facebook');
    expect(inAppBrowser(IPHONE_SAFARI)).toBeNull();
    expect(inAppBrowser(ANDROID_CHROME)).toBeNull();
  });

  it('identifica iPhone (inclusive iPad que se apresenta como Mac) e Android', () => {
    expect(platformOf(IPHONE_SAFARI)).toBe('ios');
    expect(platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('other');
    expect(platformOf(ANDROID_CHROME)).toBe('android');
  });

  it('passo a passo certo para cada celular', () => {
    expect(openOutsideSteps('WhatsApp', 'ios').join(' ')).toContain('Abrir no Safari');
    expect(openOutsideSteps('Instagram', 'android').join(' ')).toContain('Abrir no Chrome');
    expect(unblockLocationSteps('ios').join(' ')).toContain('Ajustes do Site');
    expect(unblockLocationSteps('android').join(' ')).toContain('cadeado');
  });
});
