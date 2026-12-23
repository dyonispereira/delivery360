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

  /* ---------- Rolagem suave (Lenis) ligada ao relógio do GSAP ---------- */
  gsap.registerPlugin(ScrollTrigger);
  if (window.Lenis) {
    var lenis = new Lenis({ duration: 1.1, smoothWheel: true });
    window.RESTORA_LENIS = lenis;
    lenis.on('scroll', ScrollTrigger.update);
    gsap.ticker.add(function (t) { lenis.raf(t * 1000); });
    gsap.ticker.lagSmoothing(0);
    $$('a[href^="#"]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        var id = a.getAttribute('href');
        if (id.length < 2 || a.target === '_blank') return;
        var el = $(id); if (!el) return;
        e.preventDefault(); lenis.scrollTo(id === '#topo' ? 0 : el, { offset: id === '#topo' ? 0 : -70 });
      });
    });
  }

  /* ---------- Blocos que aparecem ao rolar (página do case) ---------- */
  $$('[data-reveal], [data-card]').forEach(function (el) {
    gsap.from(el, { y: 40, opacity: 0, duration: 1, ease: 'expo.out', scrollTrigger: { trigger: el, start: 'top 88%', once: true } });
  });

  window.addEventListener('load', function () { ScrollTrigger.refresh(); });
})();
