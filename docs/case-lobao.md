# Case Lobão Burger: como publicar os números

Página: `site/case-lobao-burger.html` (restora360.com.br/case-lobao-burger.html). PDF: `site/case-lobao-burger.pdf`.

## Regras do Dyonis (21/12/2026)
- O Lobão autorizou usar o nome e os números.
- Números só depois de **30 dias de movimento**. O período começa nos primeiros pedidos (13/12/2026) e fecha em **11/01/2027**; ler os números em 12/01/2027.
- Depoimento só com a frase real do dono. Sem frase, o bloco não aparece.

## De onde sai cada número (período 13/12/2026 a 11/01/2027)
| Campo (`key`) | Onde ver no sistema | Cuidado |
| --- | --- | --- |
| `pedidos` | Pedidos concluídos do período (Gestão ou Pedidos, filtro por data) | Tirar os pedidos de teste (em dezembro um mesmo celular fez 15 pedidos de teste) |
| `proprio` | Origem dos pedidos: balcão, telefone, cardápio digital e salão sobre o total | Mostrar como porcentagem (ex.: "92%") |
| `economia` | Card "Economia com o iFood" na tela inicial (soma de dezembro e janeiro até o dia 11) | Já desconta a comissão da Restora360 do pago online |
| `canais` | Quantos canais a loja usou de fato | Hoje são 4 (balcão, telefone, cardápio digital e salão) |

Número com `value` vazio não aparece. Melhor publicar 3 ou 4 números do que um número fraco.

## Como publicar
1. No `window.CASE` da página: preencher `value` dos números, `asOf` (ex.: "11/01/2027") e, se houver, `quote` com a frase do dono.
2. Mudar `showNumbers` para `true`. O aviso "Números reais em janeiro" some sozinho.
3. Gerar o PDF de novo: `python3 -m http.server 8090 -d site` e `node scripts/case-pdf.js`.
4. Abrir o PR; o site publica sozinho no merge.
