import { followShortLink } from './shared-location.service';

const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

describe('followShortLink', () => {
  it('segue o link curto até o ponto, só por hosts do Google', async () => {
    const calls: string[] = [];
    const fake = (async (u: URL) => {
      calls.push(u.hostname);
      return redirect('https://www.google.com/maps/search/-15.62,+-56.07?entry=tts');
    }) as unknown as typeof fetch;
    expect(await followShortLink('https://maps.app.goo.gl/abc', fake)).toEqual({ lat: -15.62, lng: -56.07 });
    expect(calls).toEqual(['maps.app.goo.gl']);
  });

  it('para quando o salto vai para fora do Google ou não tem destino', async () => {
    const out = (async () => redirect('https://evil.example.com/?q=1,2')) as unknown as typeof fetch;
    expect(await followShortLink('https://maps.app.goo.gl/abc', out)).toBeNull();
    const ok200 = (async () => new Response('<html></html>', { status: 200 })) as unknown as typeof fetch;
    expect(await followShortLink('https://maps.app.goo.gl/abc', ok200)).toBeNull();
  });

  it('página de cookies do Google: usa o destino guardado', async () => {
    const consent = (async () => redirect('https://consent.google.com/m?continue=https://www.google.com/maps/place/@-15.5,-56.2,17z')) as unknown as typeof fetch;
    expect(await followShortLink('https://maps.app.goo.gl/abc', consent)).toEqual({ lat: -15.5, lng: -56.2 });
  });
});
