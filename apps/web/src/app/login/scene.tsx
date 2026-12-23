'use client';

import { useEffect, useRef, useState } from 'react';
import { COLS, CUSTOMER, FRAMES, ROWS, STEPS } from './entrega';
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

/** Onde a moto para, em px do palco, para o motoboy descer. */
const PARK = 158.4;
/** Quadros por segundo da entrega a pé. */
const FPS = 14;
const WALK_FROM = 6.9;
const WALK_TO = WALK_FROM + FRAMES / FPS;
/** O cliente pega a sacola neste segundo. */
const HANDOVER = WALK_FROM + (CUSTOMER.from + 17) / FPS;
const LOOP = WALK_TO + 5.4;
/** Paradas da moto: [segundo, posição em px do palco]. 0 = na frente do restaurante. */
const STOPS: [number, number][] = [[0, -780], [2.6, 0], [4.6, 0], [6.7, PARK], [WALK_TO + 0.3, PARK], [WALK_TO + 4.6, 1400], [LOOP, 1400]];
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
  const rider = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const customer = useRef<HTMLDivElement>(null);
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
      for (const el of [door, rider, shade, customer]) if (el.current) el.current.style.opacity = '0';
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
      const wheel = (((Math.floor((x / SPOKE) * 6) % 6) + 6) % 6) * (100 / 6);
      const frame14 = Math.floor((t - WALK_FROM) * FPS);
      const walking = frame14 >= 0 && frame14 < FRAMES;
      // Enquanto ele está a pé, a moto usa o sétimo quadro: parada e vazia.
      bike.current?.style.setProperty('--quadro', walking ? '100%' : `${wheel}%`);
      if (rider.current && shade.current) {
        rider.current.style.opacity = shade.current.style.opacity = walking ? '1' : '0';
        if (walking) {
          const [left, top, footX, footY] = STEPS[frame14];
          rider.current.style.transform = `translate3d(${(left / 128) * 100}%, ${(top / 184) * 100}%, 0)`;
          rider.current.style.backgroundPosition = `${((frame14 % COLS) / (COLS - 1)) * 100}% ${(Math.floor(frame14 / COLS) / (ROWS - 1)) * 100}%`;
          shade.current.style.transform = `translate3d(${((footX - 30) / 60) * 100}%, ${((footY - 7) / 14) * 100}%, 0)`;
        }
      }
      if (customer.current) {
        const i = frame14 - CUSTOMER.from;
        const seen = walking && i >= 0 && frame14 <= CUSTOMER.to;
        customer.current.style.opacity = seen ? '1' : '0';
        if (seen) customer.current.style.backgroundPosition = `${((i % CUSTOMER.cols) / (CUSTOMER.cols - 1)) * 100}% ${(Math.floor(i / CUSTOMER.cols) / (CUSTOMER.rows - 1)) * 100}%`;
      }
      // A rota se desenha enquanto a moto espera, some por baixo dela na ida e o resto some com ele a pé.
      const to = ease(ramp(t, 3.1, 4.5));
      const from = 0.72 * ramp(x, 8, PARK) + 0.28 * ramp(t, WALK_FROM + 2, HANDOVER);
      route.current?.setAttribute('stroke-dasharray', `0 ${from} ${Math.max(0, to - from)} 2`);
      if (route.current) route.current.style.opacity = to > from ? '1' : '0';
      if (door.current) door.current.style.opacity = String(ramp(t, HANDOVER, HANDOVER + 0.4) * (1 - ramp(t, HANDOVER + 1.6, HANDOVER + 2.4)));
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
        {/* Tela muito larga: a mesma foto espelhada continua a rua para o lado. */}
        {(['apagado', 'aceso'] as const).map((name) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={name} className={`${css.photo} ${css.espelho} ${name === 'aceso' ? css.light : ''}`} style={{ animationDelay: '0.35s' }} src={`${DIR}/${name}-1152.webp`} srcSet={set(name)} sizes={SIZES} alt="" />
        ))}
        <div className={css.fire} style={{ backgroundImage: `url(${DIR}/fogo.webp)` }} />
        <div className={css.glow} />
        <Panel />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={css.neon360} src={`${DIR}/placa-360.webp`} alt="" />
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
        <div
          ref={customer}
          className={css.customer}
          style={{ left: `${CUSTOMER.left / 14.4}%`, top: `${CUSTOMER.top / 9}%`, backgroundImage: `url(${DIR}/cliente.webp)`, backgroundSize: `${CUSTOMER.cols * 100}% ${CUSTOMER.rows * 100}%` }}
        />
        <div ref={bike} className={css.bike}>
          <div className={css.beam} />
          <div className={css.mirror} style={{ backgroundImage: `url(${DIR}/moto.webp)` }} />
          <div className={css.shadow} />
          <div className={css.neon} />
          <div ref={body} className={css.body} style={{ backgroundImage: `url(${DIR}/moto.webp)` }} />
        </div>
        <div ref={shade} className={css.shade} />
        <div ref={rider} className={css.rider} style={{ backgroundImage: `url(${DIR}/motoboy.webp)`, backgroundSize: `${COLS * 100}% ${ROWS * 100}%` }} />
      </div>
      <button type="button" className={css.pause} onClick={toggle} aria-label={still ? 'Ligar a animação da tela' : 'Pausar a animação da tela'}>
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d={still ? 'M8 5.2v13.6L19 12z' : 'M7 5h3.4v14H7zM13.6 5H17v14h-3.4z'} />
        </svg>
      </button>
    </div>
  );
}

/** Barras da tela de gestão: [altura em três momentos], na proporção da maior. */
const BARS = [[0.36, 0.52, 0.3], [0.52, 0.4, 0.66], [0.44, 0.62, 0.5], [0.65, 0.55, 0.8], [0.58, 0.74, 0.62], [0.79, 0.68, 0.9], [1, 0.86, 0.96]];

/** A tela da gestão, desenhada por cima da foto para os gráficos se mexerem. A máscara recorta a cadeira e o notebook na frente. */
function Panel() {
  return (
    <div className={css.tv} style={{ maskImage: `url(${DIR}/tela.webp)` }}>
      <svg viewBox="0 0 1280 760" preserveAspectRatio="none">
        <rect width="1280" height="760" fill="#f7f1ee" />
        <rect width="150" height="760" fill="#4a2415" />
        {[0, 1, 2, 3, 4, 5].map((i) => <rect key={i} x="45" y={60 + i * 95} width="60" height="60" rx="14" fill={i ? '#8a5a45' : '#ff8a5c'} />)}
        <text x="200" y="92" fontSize="46" fontWeight="700" fill="#4a2415">Resultado do mês</text>
        {['#ff7a45', '#37b277', '#ffbe55'].map((c, i) => (
          <g key={c}>
            <rect x={200 + i * 350} y="130" width="320" height="120" rx="20" fill="#fff" />
            <circle className={css.kpi} style={{ animationDelay: `${i * 0.7}s` }} cx={250 + i * 350} cy="190" r="25" fill={c} />
            <rect x={300 + i * 350} y="165" width="170" height="18" rx="8" fill="#dccfc6" />
            <rect className={css.meter} style={{ animationDelay: `${i * -1.3}s` }} x={300 + i * 350} y="198" width="190" height="18" rx="8" fill={c} />
          </g>
        ))}
        <rect x="200" y="280" width="670" height="430" rx="20" fill="#fff" />
        {BARS.map(([a, b, c], i) => (
          <rect key={i} className={css.bar} style={{ '--a': a, '--b': b, '--c': c, '--i': i } as React.CSSProperties} x={240 + i * 88} y="330" width="60" height="350" rx="10" fill={i === 6 ? '#37b277' : '#ff9a70'} />
        ))}
        <path className={css.trend} pathLength={1} d="M 270 545 L 358 490 L 446 515 L 534 440 L 622 462 L 710 385 L 798 325" />
        <rect x="900" y="280" width="320" height="430" rx="20" fill="#fff" />
        <g className={css.donut}>
          <circle cx="1060" cy="430" r="80" stroke="#ff7a45" />
          <circle cx="1060" cy="430" r="80" stroke="#ffbe55" pathLength={1} strokeDasharray="0.36 1" />
          <circle cx="1060" cy="430" r="80" stroke="#e8384f" pathLength={1} strokeDasharray="0.15 1" />
        </g>
        {['#ff7a45', '#ffbe55', '#e8384f'].map((c, i) => (
          <g key={c}>
            <circle cx="957" cy={587 + i * 42} r="12" fill={c} />
            <rect className={css.meter} style={{ animationDelay: `${i * -0.9}s` }} x="985" y={579 + i * 42} width={190 - i * 30} height="16" rx="7" fill="#d3c4ba" />
          </g>
        ))}
      </svg>
    </div>
  );
}
