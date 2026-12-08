# Site institucional Restora360 (restora360.com.br)

Página de vendas do produto. Fica na pasta `site/` do repositório: HTML, CSS e JS puros, **sem build**.
O sistema (painel, lojas, totem) continua em `app.restora360.com.br` (veja `dominio-e-marca.md`).

## O que tem na página
Herói animado com prints reais, faixa de canais, "Como funciona" (4 passos com tela fixa), funcionalidades
(Vender, Atender, Gerir e crescer), calculadora de lucro (exemplo app × loja própria), galeria de telas com rolagem
horizontal, comparativo por **tipo** de solução (sem citar concorrentes), planos, chamada para restaurantes piloto,
dúvidas e formulário que abre o WhatsApp.

## Bibliotecas (gratuitas, copiadas para `site/vendor`, sem CDN)
- **GSAP 3.13 + ScrollTrigger**: animações e efeitos de rolagem (licença gratuita da GSAP, uso comercial liberado).
- **Lenis 1.3.4** (MIT): rolagem suave.
- Fonte **Plus Jakarta Sans** (OFL) em `site/fonts`.
- Quem pede "reduzir movimento" no aparelho vê o site parado. Sem JS, todo o conteúdo aparece.

## Antes de publicar (A CONFIRMAR com o Dyonis)
1. `site/js/config.js`: número do WhatsApp de vendas (`55` + DDD + número). Vazio, os botões levam ao formulário.
2. Planos: o site mostra só o preço de entrada (Cardápio Digital, a partir de R$ 149) e os outros "sob consulta" (decisão do Dyonis, 30/11/2026). Preços completos em `/admin/planos`.
3. Dúvidas marcadas `<!-- A CONFIRMAR -->`: prazo de implantação e contrato.
4. ~~Rodapé: CNPJ~~ feito (Grupo GestorPec, 64.269.893/0001-58). Endereço não vai no rodapé.
5. Calculadora de lucro: números de exemplo (pizza de R$ 80, app 27%, loja própria 2%). Ajustar se quiser.
6. Prints ainda mostram o nome antigo "Delivery360"; trocar quando a renomeação das telas estiver no ar.

## Publicar no Render (site estático, grátis)
O `render.yaml` já tem o serviço `restora360-site` (pasta `site`, sem build, com cache para imagens).
1. Render → **Blueprints** → o blueprint deste repositório → **Sync** (ou **New → Static Site**, pasta de publicação `site`,
   comando de build vazio).
2. No serviço `restora360-site` → **Settings → Custom Domains**: adicione `restora360.com.br` e `www.restora360.com.br`.
3. No Registro.br (`restora360.com.br` → DNS → Configurar zona):
   | Tipo | Nome | Dados |
   | --- | --- | --- |
   | A | (vazio, o domínio raiz) | o IP que o Render mostrar |
   | CNAME | `www` | o endereço `....onrender.com` do site |
4. Volte ao Render e clique em **Verify** até aparecer o cadeado (5 min a 1 h).
5. Depois de cada mudança no site: deploy manual no Render (como no sistema).

## Ver no computador
`python3 -m http.server -d site 8080` e abra http://localhost:8080.

## SEO
Título, descrição, Open Graph (`img/og.jpg`), dados estruturados (SoftwareApplication), `robots.txt` e `sitemap.xml`
já com `restora360.com.br`. Depois de publicar: cadastrar o site no Google Search Console e enviar o sitemap.
Lighthouse (celular, servidor local sem compressão): desempenho 89, acessibilidade 100, boas práticas 100, SEO 100.
