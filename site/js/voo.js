/* Voo pelo restaurante: a rolagem escolhe o quadro, como folhear um livro de fotos.
 * Quadros em img/voo/pc (deitado) e img/voo/cel (em pé), 0 a 312, feitos no Blender (docs/site-institucional.md).
 * Sem JS, sem GSAP, com "reduzir movimento" ou "economia de dados", a página mostra a lista de fotos. */
(function () {
  'use strict';

  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var save = navigator.connection && navigator.connection.saveData;
  var sec = document.getElementById('voo');
  if (!sec || reduce || save || !window.gsap || !window.ScrollTrigger) return;

  var root = document.documentElement;
  var tela = sec.querySelector('.voo-tela');
  var canvas = sec.querySelector('canvas');
  var ctx = canvas.getContext('2d', { alpha: false });
  var abertura = sec.querySelector('.abertura');
  var paradas = [].slice.call(sec.querySelectorAll('.parada'));
  var cupom = sec.querySelector('.cupom');
  var papel = sec.querySelector('.cupom-papel');
  var emPe = function () { return window.matchMedia('(max-aspect-ratio: 1/1)').matches; };
  var blocos = [].slice.call(sec.querySelectorAll('.cupom-bloco'));
  var sombra = sec.querySelector('.voo-sombra');
  var trilho = sec.querySelector('.trilho');
  var botoes = [].slice.call(trilho.querySelectorAll('button'));
  var wa = document.querySelector('.wa-float');

  root.classList.add('is-voo');
  var veu = document.createElement('div');
  veu.className = 'voo-fim';
  tela.appendChild(veu);

  /* Trechos do voo: [último quadro, peso na rolagem]. Os pares são as paradas, onde a câmera quase para. */
  var TRECHOS = [[54, .9], [63, .8], [99, .7], [108, .8], [156, .8], [174, .9], [222, .8], [231, .8], [267, .7], [276, 1], [312, .8]];
  var TOTAL = TRECHOS.reduce(function (s, t) { return s + t[1]; }, 0);
  var ULTIMO = 312;
  var inicios = [];
  (function () { var a = 0; TRECHOS.forEach(function (t) { inicios.push(a / TOTAL); a += t[1]; }); })();

  function quadroEm(p) {
    var x = Math.min(1, Math.max(0, p)) * TOTAL, de = 0;
    for (var i = 0; i < TRECHOS.length; i++) {
      var ate = TRECHOS[i][0], peso = TRECHOS[i][1];
      if (x <= peso || i === TRECHOS.length - 1) return de + (ate - de) * Math.min(1, x / peso);
      x -= peso; de = ate;
    }
    return ULTIMO;
  }
  /** Posição da rolagem (0 a 1) no meio da parada i. */
  function meio(i) { var k = i * 2 + 1; return inicios[k] + TRECHOS[k][1] / TOTAL * .5; }

  /* ---------- Quadros ----------
   * Os arquivos ficam guardados comprimidos; só os quadros perto da câmera ficam abertos na memória, já decodificados
   * fora da linha principal. Entre um quadro e outro a imagem é deslizada e misturada (passos.json diz para onde a cena
   * anda), por isso o movimento é contínuo e não em degraus. */
  var pasta, arquivos, abertos, abrindo, passos;
  var ESPINHA = 12, ATRAS = 10, FRENTE = 22;
  function escolher() {
    var nova = window.innerWidth > window.innerHeight ? 'pc' : 'cel';
    if (nova === pasta) return false;
    if (abertos) Object.keys(abertos).forEach(fechar);
    pasta = nova; arquivos = {}; abertos = {}; abrindo = {}; passos = null;
    return true;
  }
  function fechar(f) { if (abertos[f] && abertos[f].close) abertos[f].close(); delete abertos[f]; }
  function carregar() {
    var minha = pasta, fila = [], vistos = {};
    // Primeiro os quadros espalhados pelo voo inteiro; depois os do meio, que só deixam mais macio.
    [12, 6, 3, 1].forEach(function (s) {
      for (var f = 0; f <= ULTIMO; f += s) if (!vistos[f]) { vistos[f] = 1; fila.push(f); }
    });
    var base = 'img/voo/' + minha + '/';
    fetch(base + 'passos.json').then(function (r) { return r.json(); }).then(function (j) { if (minha === pasta) passos = j; }).catch(function () {});
    var proximo = function () {
      if (!fila.length || minha !== pasta) return;
      var f = fila.shift();
      fetch(base + ('00' + f).slice(-3) + '.webp').then(function (r) { if (!r.ok) throw 0; return r.blob(); }).then(function (b) {
        if (minha === pasta) { arquivos[f] = b; abrirPerto(); }
      }).catch(function () {}).then(proximo);
    };
    for (var n = 0; n < 6; n++) proximo();
  }
  function decodificar(blob) {
    if (window.createImageBitmap) return createImageBitmap(blob);
    return new Promise(function (ok, erro) {
      var img = new Image(); img.onload = function () { URL.revokeObjectURL(img.src); ok(img); }; img.onerror = erro; img.src = URL.createObjectURL(blob);
    });
  }
  var sentido = 1;
  function precisa(f, c) {
    if (nivel > 1 && f % 3) return false;
    var d = (f - c) * sentido;
    return f % ESPINHA === 0 || (d >= -ATRAS && d <= FRENTE);
  }
  function abrirPerto() {
    var c = Math.round(atual), minha = pasta, livres = 4 - Object.keys(abrindo).length;
    Object.keys(abertos).forEach(function (f) { if (!precisa(+f, c)) fechar(f); });
    for (var d = 0; d <= ULTIMO && livres > 0; d++) {
      var par = d ? [c + d * sentido, c - d * sentido] : [c];
      for (var k = 0; k < par.length && livres > 0; k++) {
        var f = par[k];
        if (f < 0 || f > ULTIMO || !arquivos[f] || abertos[f] || abrindo[f] || !precisa(f, c)) continue;
        livres--; abrindo[f] = 1;
        (function (f) {
          decodificar(arquivos[f]).then(function (b) {
            if (minha !== pasta) { if (b.close) b.close(); return; }
            delete abrindo[f]; abertos[f] = b; sujo = true; abrirPerto();
          }, function () { if (minha === pasta) { delete abrindo[f]; delete arquivos[f]; } });
        })(f);
      }
    }
  }

  var sujo = true, desenhado = -1, alvo = 0, atual = 0, centro = -1;
  // Matrizes [a, b, c, d, e, f] como no canvas, com a imagem indo de 0 a 1.
  function vezes(m, n) {
    return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  }
  function inversa(m) {
    var d = m[0] * m[3] - m[1] * m[2];
    return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
  }
  var EU = [1, 0, 0, 1, 0, 0];
  function pintar(img, m, alfa) {
    var W = canvas.width, H = canvas.height, w = img.width, h = img.height, k = Math.max(W / w, H / h) * 1.025; // a sobra cobre a beirada quando a imagem desliza
    var t = vezes([w * k, 0, 0, h * k, (W - w * k) / 2, (H - h * k) / 2], m);
    ctx.setTransform(t[0], t[1], t[2], t[3], t[4], t[5]);
    ctx.globalAlpha = alfa;
    ctx.drawImage(img, 0, 0, 1, 1);
  }
  function tamanho() {
    // A foto tem até 1280 de largura (720 em pé): desenhar maior que isso só gastaria o computador.
    var d = Math.min(window.devicePixelRatio || 1, 1.5, (emPe() ? 720 : 1280) * [1, .75, .6][nivel] / Math.max(1, tela.clientWidth));
    canvas.width = Math.round(tela.clientWidth * d);
    canvas.height = Math.round(tela.clientHeight * d);
    ctx.imageSmoothingQuality = 'medium';
    sujo = true;
  }
  // Aparelho fraco: se os quadros demoram, desenha menor e sem mistura (1) e depois com um terço das fotos (2).
  var nivel = (navigator.hardwareConcurrency || 8) <= 2 ? 1 : 0, lentos = 0, medidos = 0;
  function medir(dt) {
    if (dt > 400) return;
    medidos++; if (dt > (nivel > 1 ? 1e3 : 28)) lentos++;
    if (medidos < 24) return;
    if (lentos > 9 && nivel < 2) { nivel++; tamanho(); }
    medidos = lentos = 0;
  }
  var parado = 0, juntos = 0;
  function desenhar(dt) {
    // No modo mais leve desenha um quadro sim, outro não: sobra tempo para o texto e a rolagem.
    juntos += dt;
    if (nivel > 1 && juntos < 30) return;
    dt = juntos; juntos = 0;
    // Persegue a rolagem com um pouco de inércia, igual em telas de 60 ou 144 Hz. Parou, assenta num quadro inteiro.
    parado += dt;
    var meta = parado > 120 ? Math.round(alvo) : alvo, falta = meta - atual;
    if (falta) {
      sentido = falta < 0 ? -1 : 1;
      atual = Math.abs(falta) < .01 ? meta : atual + falta * (1 - Math.exp(-dt / 70));
      medir(dt);
    } else if (!sujo) return;
    if (Math.round(atual) !== centro) { centro = Math.round(atual); abrirPerto(); }
    var a = Math.floor(atual), b = Math.ceil(atual);
    while (a >= 0 && !abertos[a]) a--;
    while (b <= ULTIMO && !abertos[b]) b++;
    if (a < 0 && b > ULTIMO) return;
    if (a < 0 || b > ULTIMO || a === b) { inteiro(a < 0 ? b : a); return; }
    var u = (atual - a) / (b - a);
    if (!passos || b - a > 4) { inteiro(u < .5 ? a : b); return; }
    var m = EU, some = false;
    for (var i = a; i < b; i++) { m = vezes(passos[i], m); some = some || passos[i][6]; }
    var ida = m.map(function (v, k) { return EU[k] + (v - EU[k]) * u; }), volta = vezes(ida, inversa(m));
    // Cada foto desliza até a metade do caminho; a troca é uma mistura curta. Com a moto passando rápido não mistura,
    // senão ela aparece duas vezes.
    var x = nivel || some ? (u < .5 ? 0 : 1) : Math.min(1, Math.max(0, (u - .32) / .36));
    if (x < 1) pintar(abertos[a], ida, 1);
    if (x > 0) pintar(abertos[b], volta, x);
    desenhado = -1; sujo = false;
  }
  function inteiro(f) {
    if (f !== desenhado || sujo) pintar(abertos[f], EU, 1);
    desenhado = f; sujo = false;
  }

  /* ---------- Textos e cupom ---------- */
  var ligada = -2;
  function ligar(i) {
    if (i === ligada) return;
    ligada = i;
    paradas.forEach(function (p, k) { p.classList.toggle('is-on', k === i); });
    botoes.forEach(function (b, k) { b.setAttribute('aria-current', String(k === i)); });
  }
  var impresso = -2;
  function imprimir(i) {
    if (i === impresso) return;
    impresso = i;
    cupom.classList.toggle('is-on', i >= 0);
    if (!emPe()) gsap.to(cupom, { autoAlpha: i < 0 ? 0 : 1, duration: .2 }); else gsap.set(cupom, { clearProps: 'all' });
    blocos.forEach(function (b, k) { b.classList.toggle('is-on', k <= i); b.classList.toggle('is-atual', k === i); });
    var b = blocos[i];
    papel.style.height = emPe() ? '' : i < 0 ? '0px' : (b.offsetTop + b.offsetHeight + 20) + 'px';
  }

  var guardado = {};
  /** Só mexe no estilo quando o valor muda: a rolagem chama isto a cada quadro. */
  function por(chave, valor, fn) { if (guardado[chave] !== valor) { guardado[chave] = valor; fn(valor); } }

  function andar(p) {
    var q0 = quadroEm(p);
    if (q0 !== alvo) { alvo = q0; parado = 0; }
    // Cada texto entra um pouco antes de a câmera chegar e sai quando ela parte.
    var i = -1, q = -1;
    for (var k = 0; k < 5; k++) {
      var t = k * 2 + 1, folga = TRECHOS[t - 1][1] / TOTAL * .22, fim = inicios[t] + TRECHOS[t][1] / TOTAL;
      if (p >= inicios[t] - folga && p <= fim + .006) i = k;
      if (p >= inicios[t] - folga) q = k;
    }
    ligar(i);
    var ida = p > inicios[10] + .02;
    imprimir(ida ? -1 : q);
    por('trilho', p > .05 && !ida, function (v) { trilho.classList.toggle('is-on', v); });
    var sai = Math.min(1, p / (TRECHOS[0][1] / TOTAL * .42));
    por('abertura', sai, function (v) {
      abertura.style.opacity = 1 - v;
      abertura.style.transform = 'translateY(' + (-60 * v) + 'px)';
      abertura.style.visibility = v >= 1 ? 'hidden' : 'visible';
    });
    var fecha = Math.max(0, (p - (1 - TRECHOS[10][1] / TOTAL * .22)) / (TRECHOS[10][1] / TOTAL * .22));
    por('fim', fecha.toFixed(3), function (v) { veu.style.opacity = v; veu.style.visibility = v > 0 ? 'visible' : 'hidden'; });
    por('tv', p > inicios[10] + TRECHOS[10][1] / TOTAL * .72, function (v) { tela.classList.toggle('na-tv', v); });
    // A sombra do texto some quando a câmera entra na TV.
    por('sombra', 1 - Math.min(1, Math.max(0, (p - inicios[10]) / (TRECHOS[10][1] / TOTAL * .7))), function (v) { sombra.style.opacity = v; });
  }

  gsap.registerPlugin(ScrollTrigger);
  var st = ScrollTrigger.create({ trigger: sec, start: 'top top', end: 'bottom bottom', onUpdate: function (s) { andar(s.progress); }, onRefresh: function (s) { andar(s.progress); } });
  // O botão do WhatsApp fica fora do voo e do formulário, que já tem o próprio botão.
  ScrollTrigger.create({ trigger: sec, start: 'bottom 40px', endTrigger: '#contato', end: 'top 60%', toggleClass: { targets: wa, className: 'is-on' } });

  /* ---------- Um toque na rolagem leva ao próximo ambiente ----------
   * As paradas são: abertura, os cinco ambientes e a conta logo depois do voo. Roda, dedo ou tecla andam uma parada; quem
   * arrasta a barra lateral é levado até a parada seguinte quando solta. Depois da conta a rolagem é a normal. */
  function yDe(p) { return st.start + (st.end - st.start) * p; }
  var conta = document.getElementById('lucro');
  function lugares() {
    var l = [0, 1, 2, 3, 4].map(function (i) { return yDe(meio(i)); });
    l.unshift(0);
    l.push(conta.getBoundingClientRect().top + window.scrollY - 64);
    return l.map(Math.round);
  }
  var ocupadoAte = 0, ultima = -1;
  function ocupado() { return performance.now() < ocupadoAte; }
  function ir(k, seg, fim) {
    var y = lugares()[k], L = window.RESTORA_LENIS;
    ultima = k; ocupadoAte = performance.now() + seg * 1000 + 60;
    if (L) L.scrollTo(y, { duration: seg, easing: function (t) { return 1 - Math.pow(1 - t, 1.9); }, force: true, onComplete: fim });
    else { window.scrollTo(0, y); if (fim) fim(); }
  }
  function tempo(k) { return k === 1 || k === 6 ? 1.9 : 1.6; }
  /** Anda uma parada a partir de onde a página está. Devolve false quando a rolagem normal deve seguir. */
  function passo(sentido) {
    var l = lugares(), y = window.scrollY, k;
    if (sentido > 0) { for (k = 0; k < l.length && l[k] <= y + 4; k++); if (k === l.length) return false; }
    else { if (y > l[6] + 4) return false; for (k = l.length - 1; k >= 0 && l[k] >= y - 4; k--); if (k < 0) return false; }
    ir(k, tempo(k));
    return true;
  }
  var rodaEm = 0, rodaForca = 0;
  window.addEventListener('wheel', function (e) {
    if (e.ctrlKey || !e.deltaY) return;
    var agora = performance.now(), forca = Math.abs(e.deltaY);
    // O touchpad continua mandando sinais cada vez mais fracos depois do gesto: isso não conta como um novo.
    var sobra = agora - rodaEm < 40 && forca <= rodaForca;
    rodaEm = agora; rodaForca = forca;
    var preso = ocupado() || (sobra && window.scrollY < lugares()[6] - 4);
    if (passeio) { parar(); preso = true; }
    if (preso || passo(e.deltaY > 0 ? 1 : -1)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, { passive: false, capture: true });

  // stopPropagation: a rolagem suave (Lenis) para o que está fazendo a cada toque que chega nela.
  var dedo = null;
  sec.addEventListener('touchend', function (e) { e.stopPropagation(); }, { passive: true });
  sec.addEventListener('touchstart', function (e) { e.stopPropagation(); parar(); dedo = e.touches.length === 1 ? { y: e.touches[0].clientY, x: e.touches[0].clientX } : null; }, { passive: true });
  sec.addEventListener('touchmove', function (e) {
    e.stopPropagation();
    if (!dedo || e.touches.length > 1) return;
    var dy = dedo.y - e.touches[0].clientY, dx = dedo.x - e.touches[0].clientX;
    if (e.cancelable) e.preventDefault();
    if (dedo.foi || ocupado() || Math.abs(dy) < 14 || Math.abs(dy) < Math.abs(dx)) return;
    dedo.foi = true; passo(dy > 0 ? 1 : -1);
  }, { passive: false });

  window.addEventListener('keydown', function (e) {
    parar();
    var alvoTecla = e.target, d = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1, ' ': e.shiftKey ? -1 : 1 }[e.key];
    if (!d || e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|SELECT|TEXTAREA)$/.test(alvoTecla.tagName)) return;
    if (e.key === ' ' && /^(BUTTON|A|SUMMARY)$/.test(alvoTecla.tagName)) return;
    if (ocupado() || passo(d)) e.preventDefault();
  });

  // Barra lateral, embalo do dedo ou página recarregada no meio do voo: parou entre duas paradas, segue até a próxima.
  var quieto = 0;
  window.addEventListener('scroll', function () {
    clearTimeout(quieto);
    quieto = setTimeout(function () {
      var l = lugares(), y = window.scrollY;
      if (ocupado() || passeio || y >= l[6] - 4) { if (y >= l[6] - 4) ultima = 6; return; }
      var perto = 0;
      l.forEach(function (v, k) { if (Math.abs(v - y) < Math.abs(l[perto] - y)) perto = k; });
      if (Math.abs(l[perto] - y) <= 4) { ultima = perto; return; }
      if (ultima < 0) ir(perto, 1); else passo(y > l[ultima] ? 1 : -1);
    }, 170);
  }, { passive: true });

  /* ---------- Atalhos dos ambientes e passeio automático ---------- */
  botoes.forEach(function (b, i) {
    b.addEventListener('click', function () { parar(); ir(i + 1, 1.8); });
  });
  var passeio = null;
  function parar() { if (passeio) { clearTimeout(passeio.t); passeio = null; } }
  function etapa(k) {
    var meu = passeio;
    ir(k, k === 1 ? 2.6 : 2, function () {
      if (passeio !== meu) return;
      if (k >= 6) { parar(); return; }
      meu.t = setTimeout(function () { if (passeio === meu) etapa(k + 1); }, 2600);
    });
  }
  sec.querySelector('[data-passeio]').addEventListener('click', function () { parar(); passeio = {}; etapa(1); });

  // Pelo teclado ou leitor de tela, os textos escondidos continuam alcançáveis pelo trilho de ambientes.
  escolher(); tamanho(); andar(0);
  if (document.readyState === 'complete') carregar(); else window.addEventListener('load', carregar);
  gsap.ticker.add(function (t, dt) { if (st.scroll() < st.end + window.innerHeight) desenhar(dt); });
  var largura = window.innerWidth;
  window.addEventListener('resize', function () {
    // No celular a barra do navegador muda só a altura: nesse caso não refaz nada além da tela.
    if (escolher()) carregar();
    tamanho();
    if (window.innerWidth !== largura) { largura = window.innerWidth; impresso = -2; ScrollTrigger.refresh(); }
  });
})();
