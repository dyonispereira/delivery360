# Site institucional Restora360 (restora360.com.br)

Página de vendas do produto. Fica na pasta `site/` do repositório: HTML, CSS e JS puros, **sem build**.
O sistema (painel, lojas, totem) continua em `app.restora360.com.br` (veja `dominio-e-marca.md`).

## O que tem na página
1. **Voo pelo restaurante** (`js/voo.js`): a casa aberta em 3D; a rolagem leva a câmera pelo salão, cozinha, rua, estoque e
   escritório, e entra na TV. Cada toque na rolagem (roda, dedo, tecla) anda sozinho até o próximo ambiente. Um cupom acompanha o mesmo pedido de R$ 80 e imprime as linhas até "Sobrou". O botão
   "Fazer o passeio" faz o caminho sozinho e para no primeiro gesto da pessoa.
2. **Quanto o app leva** (`js/home.js`): conta com pedidos, valor médio e taxa. Usa 2,89% e R$ 99,90: mudou o preço, troque
   `COMISSAO` e `MENSALIDADE` e o texto da nota; o cupom do voo também cita 2,89%.
3. **O sistema por dentro**: fotos reais em `img/telas` (loja de demonstração, sem o menu lateral). Refaça quando a tela mudar.
4. **Telas reais do sistema** (`.galeria`, `js/home.js`): oito telas inteiras (`img/telas/g-*`, 1600x1000 e 900). No
   computador a tela fica presa e cada toque na rolagem traz a próxima; no celular passa com o dedo, para o lado.
5. Comparativo por **tipo** de solução (sem citar concorrentes), planos em forma de carta, restaurantes piloto, dúvidas e
   formulário que abre o WhatsApp.

`js/site.js` tem o que a página do case também usa (WhatsApp, formulário, cidade, dúvidas, rolagem suave).
A página inicial usa `css/home.css`; o case usa `css/site.css`.

## Quadros do voo
- `img/voo/pc` (deitado) e `img/voo/cel` (em pé), quadros 0 a 312, mais `passos.json` (para onde a cena anda de um quadro ao
  outro). Só carregam depois que a página abriu, começando pelos mais espalhados. A página abre na memória só os quadros
  perto da câmera e desliza cada um até o próximo, para o movimento ser contínuo. Em aparelho lento o `voo.js` desenha menor
  e com menos quadros sozinho (`nivel`). Quem pede "reduzir movimento" ou "economia de dados", ou está sem JS, vê uma foto
  por ambiente.
- Feitos no Blender (`pip install bpy`) com a mesma casa da tela de login. Fonte em `site-novo/fonte` nos arquivos do projeto:
  `voo.py` + `traj.py` (caminho da câmera; `voox.py` faz os ímpares), `voop.py` (posição de cada ponto), `warp.py` (dois
  quadros intermediários por par), `passos.py` e `frames2.py` (gera os `.webp`). Mudou o número de quadros de um trecho?
  Ajuste `N` em `traj.py` e `TRECHOS` em `js/voo.js`.

## Bibliotecas (gratuitas, copiadas para `site/vendor`, sem CDN)
- **GSAP 3.13 + ScrollTrigger**: animações e efeitos de rolagem (licença gratuita da GSAP, uso comercial liberado).
- **Lenis 1.3.4** (MIT): rolagem suave.
- Fonte **Plus Jakarta Sans** (OFL) em `site/fonts`.

## Antes de publicar (A CONFIRMAR com o Dyonis)
1. ~~`site/js/config.js`: WhatsApp de vendas~~ feito: (65) 99204-4035 (13/12/2026).
2. Planos: o site mostra o plano grátis (até 30 pedidos) e o Cardápio Digital (R$ 99,90) e os outros "sob consulta" (decisão do Dyonis, 30/11/2026). Preços completos em `/admin/planos`.
3. Dúvidas marcadas `<!-- A CONFIRMAR -->`: prazo de implantação e contrato.
4. ~~Rodapé: CNPJ~~ feito (Grupo GestorPec, 64.269.893/0001-58). Endereço não vai no rodapé.
5. ~~Prints com o nome antigo "Delivery360"~~ trocados (23/12/2026).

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
