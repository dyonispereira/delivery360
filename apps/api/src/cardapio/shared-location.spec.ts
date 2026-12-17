import { parseSharedLocation } from '@delivery360/shared';

describe('parseSharedLocation (localização do WhatsApp)', () => {
  const p = (t: string) => parseSharedLocation(t);
  it('coordenadas soltas e geo:', () => {
    expect(p('-15.601234, -56.097890')).toEqual({ kind: 'POINT', point: { lat: -15.601234, lng: -56.09789 } });
    expect(p('geo:-15.6,-56.1')).toEqual({ kind: 'POINT', point: { lat: -15.6, lng: -56.1 } });
  });
  it('link que o WhatsApp manda ao compartilhar a localização', () => {
    expect(p('https://maps.google.com/maps?q=-15.6014%2C-56.0979&z=17&hl=pt-BR')).toEqual({ kind: 'POINT', point: { lat: -15.6014, lng: -56.0979 } });
    expect(p('Minha localização: https://www.google.com/maps/search/?api=1&query=-15.60,-56.09')).toEqual({ kind: 'POINT', point: { lat: -15.6, lng: -56.09 } });
  });
  it('links do Google Maps com @, !3d!4d e /search/', () => {
    expect(p('https://www.google.com/maps/place/Rua+X/@-15.5989,-56.0949,17z')).toMatchObject({ point: { lat: -15.5989, lng: -56.0949 } });
    expect(p('https://www.google.com/maps/place/X/data=!3m1!4b1!4m6!3m5!3d-15.61!4d-56.08')).toMatchObject({ point: { lat: -15.61, lng: -56.08 } });
    expect(p('https://www.google.com/maps/search/-15.62,+-56.07?entry=tts')).toMatchObject({ point: { lat: -15.62, lng: -56.07 } });
  });
  it('link curto fica para o servidor abrir; outros sites não', () => {
    expect(p('https://maps.app.goo.gl/AbC123xyz')).toEqual({ kind: 'SHORT_LINK', url: 'https://maps.app.goo.gl/AbC123xyz' });
    expect(p('https://goo.gl/maps/AbC')).toMatchObject({ kind: 'SHORT_LINK' });
    expect(p('https://goo.gl/outra-coisa')).toEqual({ kind: 'NONE' });
    expect(p('https://site-estranho.com/?q=1,2')).toEqual({ kind: 'POINT', point: { lat: 1, lng: 2 } });
    expect(p('Rua das Flores, 120')).toEqual({ kind: 'NONE' });
    expect(p('0,0')).toEqual({ kind: 'NONE' });
    expect(p('95,10')).toEqual({ kind: 'NONE' });
  });
});
