/* Restora360: comportamento e animações do site.
 * Sem animação quando o visitante pede "reduzir movimento" no aparelho.
 * Tudo aparece mesmo se o JS ou as bibliotecas falharem (as animações só partem de estados visíveis). */
(function () {
  'use strict';

  var cfg = window.RESTORA || {};
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var hasGsap = !!(window.gsap && window.ScrollTrigger);
  var motion = hasGsap && !reduce;
  var $ = function (s, el) { return (el || document).querySelector(s); };
  var $$ = function (s, el) { return Array.prototype.slice.call((el || document).querySelectorAll(s)); };

  /* ---------- WhatsApp ---------- */
  function waLink(text) {
    var num = String(cfg.whatsapp || '').replace(/\D/g, '');
    return num ? 'https://wa.me/' + num + '?text=' + encodeURIComponent(text) : null;
  }
  $$('[data-wa]').forEach(function (a) {
    var href = waLink(a.getAttribute('data-wa'));
    if (href) { a.href = href; a.target = '_blank'; a.rel = 'noopener'; }
  });

  var form = $('#form-demo');
  if (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var d = new FormData(form);
      var text = 'Olá! Quero uma demonstração do Restora360.\n' +
        'Nome: ' + d.get('nome') + '\n' +
        'Restaurante: ' + d.get('restaurante') + '\n' +
        (d.get('cidade') ? 'Cidade: ' + d.get('cidade') + '\n' : '') +
        'Interesse: ' + d.get('interesse');
      var href = waLink(text);
      var msg = $('.form-msg', form);
      if (href) { window.open(href, '_blank', 'noopener'); msg.textContent = 'Abrimos o WhatsApp para você. É só enviar.'; }
      else { msg.textContent = 'WhatsApp de contato ainda não configurado.'; }
    });
  }

  /* ---------- Cidade: lista todas do Brasil e filtra enquanto digita ----------
   * Se a lista não carregar, o campo continua aceitando o texto digitado. */
  var cityInput = $('#f-cidade');
  var cityList = $('#lista-cidades');
  if (cityInput && cityList && window.fetch) {
    var plain = function (s) {
      return s.normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    };
    var cities = null;
    var active = -1;
    var drawCities = function () {
      var q = plain(cityInput.value);
      var starts = [];
      var inside = [];
      (cities || []).forEach(function (c) {
        var at = (' ' + c.key).indexOf(' ' + q);
        if (at === 0) starts.push(c);
        else if (at > 0) inside.push(c);
      });
      var shown = starts.concat(inside);
      cityList.textContent = '';
      shown.forEach(function (c, i) {
        var li = document.createElement('li');
        li.id = 'cidade-' + i;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        li.textContent = c.label;
        cityList.appendChild(li);
      });
      active = -1;
      cityInput.removeAttribute('aria-activedescendant');
      cityList.hidden = !shown.length || document.activeElement !== cityInput;
      cityInput.setAttribute('aria-expanded', String(!cityList.hidden));
    };
    var closeCities = function () { cityList.hidden = true; cityInput.setAttribute('aria-expanded', 'false'); };
    var pickCity = function (li) { cityInput.value = li.textContent; closeCities(); };
    cityInput.addEventListener('focus', function () {
      if (cities) return drawCities();
      fetch('js/cidades-br.json').then(function (r) { return r.json(); }).then(function (byUf) {
        cities = [];
        Object.keys(byUf).forEach(function (uf) {
          byUf[uf].forEach(function (name) { cities.push({ label: name + ' - ' + uf, key: plain(name + ' ' + uf) }); });
        });
        cities.sort(function (a, b) { return a.key < b.key ? -1 : 1; });
        drawCities();
      }).catch(function () {});
    });
    cityInput.addEventListener('input', drawCities);
    cityInput.addEventListener('blur', closeCities);
    cityList.addEventListener('mousedown', function (e) {
      e.preventDefault();
      if (e.target.tagName === 'LI') pickCity(e.target);
    });
    cityInput.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') return closeCities();
      if (cityList.hidden) return;
      var items = cityList.children;
      if (e.key === 'Enter' && (active >= 0 || cityInput.value.trim())) {
        e.preventDefault();
        pickCity(items[Math.max(active, 0)]);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (items[active]) items[active].setAttribute('aria-selected', 'false');
        active = Math.max(0, Math.min(items.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
        items[active].setAttribute('aria-selected', 'true');
        items[active].scrollIntoView({ block: 'nearest' });
        cityInput.setAttribute('aria-activedescendant', items[active].id);
      }
    });
  }

  /* ---------- Menu fica escuro ao rolar ---------- */
  var nav = $('.nav');
  function onScrollNav() { nav.classList.toggle('is-solid', window.scrollY > 24); }
  window.addEventListener('scroll', onScrollNav, { passive: true });
  onScrollNav();

  /* ---------- Como funciona: passo ativo troca a tela ---------- */
  var steps = $$('.step');
  var stageItems = $$('.stage-item');
  var progress = $('.stage-progress');
  function setStep(i) {
    steps.forEach(function (s, k) { s.classList.toggle('is-on', k === i); });
    stageItems.forEach(function (s, k) { s.classList.toggle('is-on', k === i); });
    if (progress) progress.style.setProperty('--p', (i + 1) / steps.length);
  }
  if ('IntersectionObserver' in window && steps.length) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) setStep(+en.target.getAttribute('data-step')); });
    }, { rootMargin: '-45% 0px -45% 0px' });
    steps.forEach(function (s) { io.observe(s); });
    setStep(0);
  }

  /* ---------- Calculadora de lucro (exemplo) ---------- */
  var cenarios = {
    app: { taxa: 21.6, cmv: 28, emb: 3, imp: 4.8 },
    loja: { taxa: 1.6, cmv: 28, emb: 3, imp: 4.8 },
  };
  var VENDA = 80;
  var atual = { taxa: 21.6, cmv: 28, emb: 3, imp: 4.8 };
  var brl = function (v) { return v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  function pintar(v) {
    ['taxa', 'cmv', 'emb', 'imp'].forEach(function (k) {
      $('[data-v="' + k + '"]').textContent = '− R$ ' + brl(v[k]);
      $('[data-b="' + k + '"]').style.setProperty('--w', (v[k] / VENDA * 100) + '%');
    });
    $('[data-v="sobra"]').textContent = 'R$ ' + brl(VENDA - v.taxa - v.cmv - v.emb - v.imp);
  }
  $$('.seg button').forEach(function (b) {
    b.addEventListener('click', function () {
      $$('.seg button').forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); });
      var alvo = cenarios[b.getAttribute('data-canal')];
      if (motion) {
        gsap.to(atual, { taxa: alvo.taxa, cmv: alvo.cmv, emb: alvo.emb, imp: alvo.imp, duration: 0.7, ease: 'power3.out', onUpdate: function () { pintar(atual); } });
      } else { Object.assign(atual, alvo); pintar(atual); }
    });
  });

  /* ---------- Dúvidas: abre com altura suave ---------- */
  if (motion) {
    $$('details').forEach(function (d) {
      var sum = $('summary', d), ans = $('.ans', d);
      sum.addEventListener('click', function (e) {
        e.preventDefault();
        if (d.open) {
          gsap.to(ans, { height: 0, duration: 0.22, ease: 'power2.in', onComplete: function () { d.open = false; ans.style.height = ''; } });
        } else {
          d.open = true;
          gsap.fromTo(ans, { height: 0 }, { height: 'auto', duration: 0.32, ease: 'power3.out', clearProps: 'height' });
        }
      });
    });
  }

  if (!motion) return;

  /* ================= Animações (GSAP + ScrollTrigger + Lenis) ================= */
  gsap.registerPlugin(ScrollTrigger);

  // Rolagem suave (Lenis) ligada ao relógio do GSAP.
  if (window.Lenis) {
    var lenis = new Lenis({ duration: 1.1, smoothWheel: true });
    lenis.on('scroll', ScrollTrigger.update);
    gsap.ticker.add(function (t) { lenis.raf(t * 1000); });
    gsap.ticker.lagSmoothing(0);
    $$('a[href^="#"]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        var id = a.getAttribute('href');
        if (id.length < 2 || a.target === '_blank') return;
        var el = $(id); if (!el) return;
        e.preventDefault(); lenis.scrollTo(el, { offset: -70 });
      });
    });
  }

  // Herói: título palavra por palavra.
  var title = $('[data-split]');
  if (title) {
    var parts = [];
    title.childNodes.forEach(function (n) {
      if (n.nodeType === 3) n.textContent.split(/(\s+)/).forEach(function (t) { parts.push(t.trim() ? '<span class="w"><span>' + t + '</span></span>' : t); });
      else parts.push('<span class="w"><span>' + n.outerHTML + '</span></span>');
    });
    title.setAttribute('aria-label', title.textContent);
    title.innerHTML = parts.join('');
    $$('.w', title).forEach(function (w) { w.setAttribute('aria-hidden', 'true'); });
  }
  var tl = gsap.timeline({ defaults: { ease: 'expo.out' } });
  tl.from('[data-split] .w > span', { yPercent: 110, duration: 0.9, stagger: 0.035 })
    .from('[data-hero]', { y: 24, opacity: 0, duration: 0.9, stagger: 0.08 }, 0.35)
    .from('.hero .browser', { y: 60, opacity: 0, rotateX: 8, duration: 1.3 }, 0.2)
    .from('.hero-phone', { y: 120, opacity: 0, duration: 1.3 }, 0.45)
    .from('.chip', { scale: 0.85, opacity: 0, y: 16, duration: 0.8, stagger: 0.12, ease: 'back.out(1.6)' }, 0.9);

  // Herói: profundidade ao rolar.
  $$('.hero [data-depth]').forEach(function (el) {
    gsap.to(el, { yPercent: -12 * parseFloat(el.getAttribute('data-depth')), ease: 'none', scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true } });
  });

  // Herói: leve movimento com o mouse (só computador).
  if (window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    var stage = $('.hero-stage');
    var movers = $$('[data-depth]', stage).map(function (el) {
      return { d: parseFloat(el.getAttribute('data-depth')), x: gsap.quickTo(el, 'x', { duration: 0.8, ease: 'power3' }), y: gsap.quickTo(el, 'y', { duration: 0.8, ease: 'power3' }) };
    });
    $('.hero').addEventListener('pointermove', function (e) {
      var cx = e.clientX / window.innerWidth - 0.5, cy = e.clientY / window.innerHeight - 0.5;
      movers.forEach(function (m) { m.x(cx * 18 * m.d); m.y(cy * 12 * m.d); });
    });
  }

  // Blocos que aparecem ao rolar.
  $$('[data-reveal]').forEach(function (el) {
    gsap.from(el, { y: 40, opacity: 0, duration: 1, ease: 'expo.out', scrollTrigger: { trigger: el, start: 'top 88%', once: true } });
  });
  ScrollTrigger.batch('[data-card]', {
    start: 'top 90%', once: true,
    onEnter: function (b) { gsap.from(b, { y: 50, opacity: 0, duration: 0.9, ease: 'expo.out', stagger: 0.07 }); },
  });

  // Prints dentro dos cartões sobem um pouco ao rolar.
  $$('.card-shots img').forEach(function (img, i) {
    gsap.fromTo(img, { y: 30 + (i % 2) * 20 }, { y: 0, ease: 'none', scrollTrigger: { trigger: img.closest('.card'), start: 'top bottom', end: 'bottom 60%', scrub: true } });
  });

  // Barra de progresso da história acompanha a rolagem.
  if (progress) {
    ScrollTrigger.create({ trigger: '.story-steps', start: 'top center', end: 'bottom center', onUpdate: function (s) { progress.style.setProperty('--p', Math.max(0.06, s.progress)); } });
  }

  // Calculadora: barras crescem quando aparecem.
  ScrollTrigger.create({
    trigger: '.calc', start: 'top 75%', once: true,
    onEnter: function () {
      var zero = { taxa: 0, cmv: 0, emb: 0, imp: 0 };
      var alvo = Object.assign({}, atual);
      Object.assign(atual, zero);
      gsap.to(atual, Object.assign({ duration: 1.2, ease: 'power3.out', delay: 0.2, onUpdate: function () { pintar(atual); } }, alvo));
    },
  });

  // Linhas do comparativo entram em sequência.
  gsap.from('.compare tbody tr', { x: -20, opacity: 0, duration: 0.6, ease: 'power3.out', stagger: 0.05, scrollTrigger: { trigger: '.compare table', start: 'top 80%', once: true } });

  // Galeria: rolagem horizontal fixa no computador; no celular é arrastar com o dedo.
  ScrollTrigger.matchMedia({
    '(min-width: 1000px)': function () {
      var track = $('.gallery-track');
      document.documentElement.classList.add('is-hscroll');
      var dist = function () { return track.scrollWidth - window.innerWidth + 56; };
      var tw = gsap.to(track, {
        x: function () { return -dist(); }, ease: 'none',
        scrollTrigger: { trigger: '.gallery-pin', start: 'top top', end: function () { return '+=' + dist(); }, pin: true, pinSpacing: true, scrub: 0.6, invalidateOnRefresh: true },
      });
      return function () { document.documentElement.classList.remove('is-hscroll'); tw.kill(); gsap.set(track, { clearProps: 'x' }); };
    },
  });

  window.addEventListener('load', function () { ScrollTrigger.refresh(); });
})();
