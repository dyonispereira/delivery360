# Site institucional Restora360 (`/site`)

Site de vendas do Restora360 (produto da GestorPec). Estático: HTML, CSS e JS puros, sem etapa de build.

- `index.html`: a página inteira (textos em português).
- `css/site.css`: visual. `js/site.js`: animações. `js/config.js`: **WhatsApp e e-mail de contato** (preencher antes de publicar).
- `vendor/`: bibliotecas gratuitas copiadas para cá (sem CDN): GSAP 3.13 + ScrollTrigger (licença "no charge" da GSAP) e Lenis 1.3.4 (MIT, rolagem suave).
- `img/`: prints reais do sistema em WebP (dados de demonstração).

Ver localmente: `npx serve site` ou `python3 -m http.server -d site 8080`.
Publicar: veja `docs/site-institucional.md`.
