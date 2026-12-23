/* Página inicial: conta do lucro, telas do sistema e cor do menu. */
(function () {
  'use strict';

  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var motion = !!(window.gsap && window.ScrollTrigger) && !reduce;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return [].slice.call((el || document).querySelectorAll(s)); };

  /* ---------- Menu claro sobre as partes claras ---------- */
  var nav = $('.nav');
  var claras = $$('.lucro, .telas, .compara, .piloto, .faq');
  var voo = $('.voo'), tela = $('.voo-tela');
  /** No fim do voo a câmera entra na TV do escritório, que é clara (js/voo.js). */
  function naTv() { return tela.classList.contains('na-tv') && voo.getBoundingClientRect().bottom > 71; }
  function pintarMenu() {
    nav.classList.toggle('is-dia', naTv() || claras.some(function (s) { var r = s.getBoundingClientRect(); return r.top <= 71 && r.bottom > 71; }));
    var escuro = !nav.classList.contains('is-dia') && ($('.carta').getBoundingClientRect().top <= 71 || $('.galeria').getBoundingClientRect().top <= 71);
    nav.style.backgroundColor = escuro ? '#170d09' : '';
  }
  window.addEventListener('scroll', pintarMenu, { passive: true });
  pintarMenu();

  /* ---------- Quanto o app leva ----------
   * Loja online: 2,89% do que é pago online + R$ 99,90 (plano Cardápio Digital). Mudou o preço? Troque aqui e no texto. */
  var COMISSAO = 0.0289, MENSALIDADE = 99.9;
  var campos = { pedidos: $('#c-pedidos'), ticket: $('#c-ticket'), taxa: $('#c-taxa') };
  var visto = { app: 0, loja: 0 };
  var inteiro = function (v) { return Math.round(v).toLocaleString('pt-BR'); };
  var brl = function (v) { return (Math.round(v) < 0 ? '− ' : '') + 'R$ ' + inteiro(Math.abs(v)); };
  function escrever() {
    $('[data-v="app"]').textContent = brl(visto.app);
    $('[data-v="loja"]').textContent = brl(visto.loja);
    // Subtrai os valores já arredondados: a conta na tela sempre fecha.
    $('[data-v="sobra"]').textContent = brl(Math.round(visto.app) - Math.round(visto.loja));
    var maior = Math.max(visto.app, visto.loja, 1);
    $('.conta-linha.app').style.setProperty('--w', visto.app / maior);
    $('.conta-linha.loja').style.setProperty('--w', visto.loja / maior);
  }
  function calcular() {
    var n = +campos.pedidos.value, t = +campos.ticket.value, x = +campos.taxa.value;
    $('[data-o="pedidos"]').textContent = inteiro(n);
    $('[data-o="ticket"]').textContent = 'R$ ' + t;
    $('[data-o="taxa"]').textContent = x + '%';
    Object.keys(campos).forEach(function (k) { var c = campos[k]; c.style.setProperty('--v', (c.value - c.min) / (c.max - c.min) * 100 + '%'); });
    var alvo = { app: n * t * x / 100, loja: n * t * COMISSAO + MENSALIDADE };
    if (motion) gsap.to(visto, { app: alvo.app, loja: alvo.loja, duration: .45, ease: 'power3.out', overwrite: true, onUpdate: escrever });
    else { visto = alvo; escrever(); }
  }
  Object.keys(campos).forEach(function (k) { campos[k].addEventListener('input', calcular); });
  if (motion) ScrollTrigger.create({ trigger: '.conta', start: 'top 80%', once: true, onEnter: calcular });
  calcular();

  /* ---------- Telas do sistema ---------- */
  var quadro = $('.palco-quadro');
  function mostrar(b) {
    if (b.getAttribute('aria-expanded') === 'true' && quadro.getAttribute('data-atual') === b.dataset.tela) return;
    $$('button', b.closest('.itens')).forEach(function (x) { x.setAttribute('aria-expanded', String(x === b)); });
    quadro.setAttribute('data-atual', b.dataset.tela);
    var img = new Image(), cel = b.dataset.tipo === 'cel';
    img.alt = b.textContent;
    if (cel) img.className = 'cel';
    img.src = 'img/telas/' + b.dataset.tela + (b.dataset.tipo === 'pc' && window.innerWidth * (window.devicePixelRatio || 1) <= 1200 ? '-800' : '') + '.webp';
    var trocar = function () {
      if (quadro.getAttribute('data-atual') !== b.dataset.tela) return;
      var antigas = $$('img', quadro);
      quadro.appendChild(img);
      var limpar = function () { antigas.forEach(function (o) { o.remove(); }); };
      if (!motion) return limpar();
      gsap.to(antigas, { opacity: 0, duration: .3 });
      gsap.fromTo(img, { yPercent: 16, clipPath: 'inset(0 0 100% 0 round 10px)' }, { yPercent: 0, clipPath: 'inset(0 0 0% 0 round 10px)', duration: .7, ease: 'expo.out', clearProps: 'clipPath', onComplete: limpar });
    };
    if (img.decode) img.decode().then(trocar, trocar); else img.onload = trocar;
  }
  $('.palco-quadro img').className = 'cel';
  quadro.setAttribute('data-atual', 'loja');
  $$('.itens button').forEach(function (b) { b.addEventListener('click', function () { mostrar(b); }); });

  var abas = $$('.abas button');
  function abrirAba(i, foco) {
    abas.forEach(function (a, k) {
      a.setAttribute('aria-selected', String(k === i));
      a.tabIndex = k === i ? 0 : -1;
      $('#grupo-' + k).hidden = k !== i;
    });
    if (foco) abas[i].focus();
    mostrar($('#grupo-' + i + ' [aria-expanded="true"]'));
    if (motion) ScrollTrigger.refresh();
  }
  abas.forEach(function (a, i) {
    a.tabIndex = i ? -1 : 0;
    a.addEventListener('click', function () { abrirAba(i); });
    a.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight') abrirAba((i + 1) % abas.length, true);
      if (e.key === 'ArrowLeft') abrirAba((i + abas.length - 1) % abas.length, true);
    });
  });

  /* ---------- Telas reais ----------
   * No computador a tela fica presa e cada toque na rolagem traz a próxima. No celular passa com o dedo, para o lado. */
  (function () {
    var gal = $('.galeria'), janela = $('.galeria-janela'), fita = $('.galeria-fita'), itens = $$('li', fita);
    var setas = $$('.galeria-setas button'), conta = $('.galeria-setas b'), n = itens.length, atual = -1;
    var larga = window.matchMedia('(min-width: 960px) and (min-height: 600px) and (min-aspect-ratio: 1/1)');
    function marcar(i) {
      if (i === atual) return;
      atual = i; conta.textContent = i + 1;
      setas[0].disabled = i === 0; setas[1].disabled = i === n - 1;
    }
    var presa = function () { return motion && larga.matches; };
    function meioDe(i) { return itens[i].offsetLeft + itens[i].offsetWidth / 2 - janela.clientWidth / 2; }
    janela.addEventListener('scroll', function () {
      if (presa()) return;
      var perto = 0;
      itens.forEach(function (_, i) { if (Math.abs(meioDe(i) - janela.scrollLeft) < Math.abs(meioDe(perto) - janela.scrollLeft)) perto = i; });
      marcar(perto);
    }, { passive: true });
    setas.forEach(function (b) {
      b.addEventListener('click', function () {
        var i = Math.min(n - 1, Math.max(0, atual + +b.dataset.lado));
        if (presa()) ir(i); else janela.scrollTo({ left: meioDe(i), behavior: reduce ? 'auto' : 'smooth' });
      });
    });
    marcar(0);
    if (!motion) return;

    function arrumar() {
      gal.classList.toggle('is-presa', larga.matches);
      gal.style.setProperty('--n', n - 1);
      janela.tabIndex = larga.matches ? -1 : 0;
      if (larga.matches) janela.scrollLeft = 0;
      else { fita.style.transform = ''; itens.forEach(function (li) { li.style.transform = li.style.opacity = ''; }); }
    }
    arrumar();
    var passoX = 0;
    function medir() { passoX = itens[1].offsetLeft - itens[0].offsetLeft; }
    function pintar(p) {
      if (!presa()) return;
      var x = p * (n - 1);
      fita.style.transform = 'translate3d(' + (-x * passoX).toFixed(1) + 'px,0,0)';
      itens.forEach(function (li, i) {
        var d = Math.max(-1, Math.min(1, i - x)), a = Math.abs(d);
        li.style.transform = 'perspective(1600px) rotateY(' + (-d * 16).toFixed(2) + 'deg) scale(' + (1 - a * .1).toFixed(3) + ')';
        li.style.opacity = (1 - a * .6).toFixed(3);
        li.style.setProperty('--f', Math.max(0, 1 - a * 2.5).toFixed(2));
      });
      marcar(Math.round(x));
    }
    var st = ScrollTrigger.create({ trigger: gal, start: 'top top', end: 'bottom bottom', onUpdate: function (s) { pintar(s.progress); }, onRefresh: function (s) { medir(); pintar(s.progress); } });
    larga.addEventListener('change', function () { arrumar(); ScrollTrigger.refresh(); });

    /* Rolagem por passos, como no voo (js/voo.js) */
    var livreEm = 0, rodaEm = 0, rodaForca = 0, quieto = 0, dono = false;
    function yDe(i) { return Math.round(st.start + (st.end - st.start) * i / (n - 1)); }
    function ocupado() { return performance.now() < livreEm; }
    function ir(i) {
      var seg = .85, L = window.RESTORA_LENIS;
      livreEm = performance.now() + seg * 1000 + 40; dono = true;
      if (L) L.scrollTo(yDe(i), { duration: seg, easing: function (t) { return 1 - Math.pow(1 - t, 2.6); }, force: true });
      else window.scrollTo(0, yDe(i));
    }
    /** Devolve false quando a rolagem normal deve seguir (fora da galeria, antes da primeira ou depois da última tela). */
    function passo(sentido) {
      if (!presa()) return false;
      var y = window.scrollY, perto = window.innerHeight * .4, i;
      if (y < st.start - 4) { if (sentido < 0 || y < st.start - perto) return false; ir(0); return true; }
      if (y > st.end + 4) { if (sentido > 0 || y > st.end + perto) return false; ir(n - 1); return true; }
      if (sentido > 0) { for (i = 0; i < n && yDe(i) <= y + 4; i++); } else { for (i = n - 1; i >= 0 && yDe(i) >= y - 4; i--); }
      if (i < 0 || i === n) return false;
      ir(i); return true;
    }
    window.addEventListener('wheel', function (e) {
      if (e.ctrlKey || !e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      var agora = performance.now(), forca = Math.abs(e.deltaY);
      // O fim do embalo do touchpad não conta como um toque novo.
      var sobra = dono && agora - rodaEm < 40 && forca <= rodaForca;
      rodaEm = agora; rodaForca = forca;
      if (!presa()) return;
      if (ocupado() || sobra || passo(e.deltaY > 0 ? 1 : -1)) { e.preventDefault(); e.stopImmediatePropagation(); } else dono = false;
    }, { passive: false, capture: true });
    window.addEventListener('keydown', function (e) {
      var d = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1, ' ': e.shiftKey ? -1 : 1 }[e.key], y = window.scrollY;
      if (presa() && y >= st.start - 4 && y <= st.end + 4) d = d || { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d || e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || (e.key === ' ' && /^(BUTTON|A|SUMMARY)$/.test(e.target.tagName))) return;
      if (e.target.getAttribute('role') === 'tab') return;
      if ((ocupado() && presa()) || passo(d)) e.preventDefault();
    });
    // Parou entre duas telas (barra lateral, dedo ou embalo): encaixa na mais próxima.
    window.addEventListener('scroll', function () {
      clearTimeout(quieto);
      quieto = setTimeout(function () {
        var y = window.scrollY;
        if (!presa() || ocupado() || y <= st.start || y >= st.end) return;
        var i = Math.round((y - st.start) / (st.end - st.start) * (n - 1));
        if (Math.abs(yDe(i) - y) > 4) ir(i);
      }, 170);
    }, { passive: true });
  })();

  /* ---------- Fecho: a casa sobe devagar atrás do formulário ---------- */
  if (motion) gsap.fromTo('.cta-foto img', { yPercent: -10 }, { yPercent: 0, ease: 'none', scrollTrigger: { trigger: '.cta', start: 'top bottom', end: 'bottom bottom', scrub: true } });
})();
