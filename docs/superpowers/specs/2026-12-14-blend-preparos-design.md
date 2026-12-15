# Blend por percentual nos preparos

Pedido do Talles (08/12/2026). Aprovado com o mockup em `/mnt/project-files/blend-cmv/exemplo-blend.png`.

## Por quê
O hambúrguer da casa é uma mistura de cortes (60/40, 40/30/30...). O dono quer montar a receita em %,
ver o peso previsto de cada corte e saber se a cozinha está seguindo a proporção.

## Como ficou
- **Preparo** (`Prep.blendUnitGrams`): modo "Blend por percentual". Peso cru de 1 unidade + rendimento + % de cada corte
  (livre, quantos cortes quiser, precisa fechar 100%, só cortes em peso). A quantidade do lote é recalculada no servidor
  pelo % (`applyBlend`), então custo, ficha técnica e baixa de estoque continuam como antes.
- **Produção**: campo opcional "usou de verdade" por corte. O estoque baixa o real (em branco = previsto).
  Cada produção grava previsto x real em `prep_productions`.
- **Relatório** (`GET /estoque/producao/proporcao`, aba Estoque): meta x real por corte, aderência
  (100 − soma das diferenças / 2), peso médio de 1 unidade e custo acima da receita. Só lotes com peso real.

## Financeiro
- A ficha do lanche usa o custo da receita (meta) = CMV pela ficha.
- A DRE segue com o CMV real pelas compras (grupo 3). A produção não lança nada no financeiro.
- O "custo acima da receita" explica parte da diferença entre os dois.

## Fora do escopo
- Rateio da quebra/perda de cozimento; alerta automático quando a aderência cair.
