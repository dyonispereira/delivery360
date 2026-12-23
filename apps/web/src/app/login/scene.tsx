'use client';

import { useEffect, useRef, useState } from 'react';
import css from './scene.module.css';

export type SceneMode = 'normal' | 'conferindo' | 'erro' | 'aceso';

/*
 * A casa aberta ao pôr do sol na praia: fotos em 3D feitas para esta tela, em public/cena-login.
 * Tudo é medido num palco de 1440 x 900; o CSS aumenta ou diminui o palco inteiro.
 */
const DIR = '/cena-login';
const set = (name: string) => `${DIR}/${name}-1152.webp 1152w, ${DIR}/${name}.webp 2304w`;
const SIZES = '(min-aspect-ratio: 6/5) max(100vw, 160vh), 134vw';

/** As partes que acendem, na ordem em que acendem. */
const ROOMS = ['cozinha', 'salao', 'estoque', 'gestao', 'letreiro'] as const;

/** Palmeiras da calçada, soltas da foto para balançar com o vento: [esquerda, topo, largura, altura] no palco. */
const PALMS = [[0, 60, 190, 668], [740, 0, 290, 728], [965, 90, 300, 638]] as const;

/** Escolha de deixar a cena parada, guardada no aparelho. */
const STILL_KEY = 'login:cena-parada';

/** Rota no asfalto, da frente do restaurante até a porta do cliente. */
const ROUTE = 'M 754 755.5 C 820 756 885 755 925 750 C 955 746 968 740 964 731';

/** Contorno de neon da placa: o brilho corre por ele. */
const SIGN = 'M 270 255 V 166 H 607 V 255';

const LOOP = 17;
/** Paradas da moto: [segundo, posição em px do palco]. 0 = na frente do restaurante. */
const STOPS: [number, number][] = [[0, -780], [2.6, 0], [4.6, 0], [7.4, 205], [10.6, 205], [13.4, 980], [LOOP, 980]];
/** Distância que a roda anda para voltar ao mesmo desenho (cinco raios, seis quadros). */
const SPOKE = 39.6;

/** Arranca e freia macio. */
const ease = (u: number) => u * u * u * (u * (6 * u - 15) + 10);
export function rideAt(t: number) {
  let i = 0;
  while (i < STOPS.length - 2 && t >= STOPS[i + 1][0]) i++;
  const [[t0, x0], [t1, x1]] = [STOPS[i], STOPS[i + 1]];
  return x0 + (x1 - x0) * ease(Math.min(1, Math.max(0, (t - t0) / (t1 - t0))));
}
const ramp = (t: number, from: number, to: number) => Math.min(1, Math.max(0, (t - from) / (to - from)));

export function Scene({ mode }: { mode: SceneMode }) {
  const [ready, setReady] = useState(false);
  const [still, setStill] = useState(false);
  const bike = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const route = useRef<SVGPathElement>(null);
  const door = useRef<HTMLDivElement>(null);
  const lights = useRef<HTMLImageElement>(null);

  useEffect(() => {
    try {
      setStill(localStorage.getItem(STILL_KEY) === '1');
    } catch {}
  }, []);

  function toggle() {
    setStill(!still);
    try {
      localStorage.setItem(STILL_KEY, still ? '0' : '1');
    } catch {}
  }

  // A foto acesa precisa ter chegado antes de as luzes acenderem.
  useEffect(() => {
    const img = lights.current;
    if (!img) return;
    let live = true;
    const go = () => live && setReady(true);
    img.decode().then(go, go);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    /*
     * A cena se mexe mesmo com os "efeitos de animação" do Windows desligados, que é comum em PC de loja
     * (pedido do Talles, 23/12/2026). Quem se incomoda usa o botão de pausar, e a escolha fica guardada.
     */
    if (still) {
      if (bike.current) bike.current.style.transform = 'none';
      if (route.current) route.current.style.opacity = '0';
      if (door.current) door.current.style.opacity = '0';
      return;
    }
    let frame = 0;
    let start = 0;
    let last = rideAt(0);
    let speed = 0;
    let tilt = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      start ||= now;
      const t = ((now - start) / 1000) % LOOP;
      const x = rideAt(t);
      const step = Math.abs(x - last) > 200 ? 0 : x - last;
      last = x;
      // Levanta de leve a frente ao arrancar e abaixa ao frear.
      tilt += (Math.max(-1.4, Math.min(1.4, (speed - step) * 5)) - tilt) * 0.12;
      speed = step;
      if (bike.current) bike.current.style.transform = `translate3d(${(x / 270) * 100}%, 0, 0)`;
      if (body.current) body.current.style.transform = `rotate(${tilt.toFixed(3)}deg)`;
      const wheel = (((Math.floor((x / SPOKE) * 6) % 6) + 6) % 6) * 20;
      bike.current?.style.setProperty('--quadro', `${wheel}%`);
      // A rota se desenha enquanto a moto espera e some por baixo dela na ida.
      const to = ease(ramp(t, 3.1, 4.5));
      const from = ramp(x, 8, 205);
      route.current?.setAttribute('stroke-dasharray', `0 ${from} ${Math.max(0, to - from)} 2`);
      if (route.current) route.current.style.opacity = to > from ? '1' : '0';
      if (door.current) door.current.style.opacity = String(ramp(t, 7.3, 7.7) * (1 - ramp(t, 10.8, 11.6)));
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [ready, still]);

  return (
    <div data-cena className={css.scene} data-pronto={ready} data-modo={mode} data-parada={still}>
      <div aria-hidden className={css.stage}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={css.photo} src={`${DIR}/apagado-1152.webp`} srcSet={set('apagado')} sizes={SIZES} alt="" fetchPriority="high" />
        {ROOMS.map((room, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={room} ref={i ? undefined : lights} className={`${css.photo} ${css.light}`} data-parte={room} style={{ animationDelay: `${0.35 + i * 0.26}s` }} src={`${DIR}/aceso-1152.webp`} srcSet={set('aceso')} sizes={SIZES} alt="" />
        ))}
        <div className={css.fire} style={{ backgroundImage: `url(${DIR}/fogo.webp)` }} />
        <div className={css.glow} />
        <svg className={css.sign} viewBox="0 0 1440 900">
          <path d={SIGN} pathLength={1} />
          <path d={SIGN} pathLength={1} />
        </svg>
        <div className={css.sun} />
        {PALMS.map(([x, y, w, h], i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={i} className={css.palm} data-n={i} style={{ left: `${x / 14.4}%`, top: `${y / 9}%`, width: `${w / 14.4}%`, height: `${h / 9}%` }} src={`${DIR}/palmeira-${i + 1}.webp`} alt="" />
        ))}
        <div ref={door} className={css.door} />
        <svg className={css.route} viewBox="0 0 1440 900">
          <path ref={route} d={ROUTE} pathLength={1} />
        </svg>
        <div ref={bike} className={css.bike}>
          <div className={css.beam} />
          <div className={css.mirror} style={{ backgroundImage: `url(${DIR}/moto.webp)` }} />
          <div className={css.shadow} />
          <div className={css.neon} />
          <div ref={body} className={css.body} style={{ backgroundImage: `url(${DIR}/moto.webp)` }} />
        </div>
      </div>
      <button type="button" className={css.pause} onClick={toggle} aria-label={still ? 'Ligar a animação da tela' : 'Pausar a animação da tela'}>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d={still ? 'M8 5.2v13.6L19 12z' : 'M7 5h3.4v14H7zM13.6 5H17v14h-3.4z'} />
        </svg>
      </button>
    </div>
  );
}
