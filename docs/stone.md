# Maquininha Stone no PDV (Connect Stone 2.0)

O caixa cobra pelo PDV, o pedido aparece na maquininha Stone, o cliente paga nela e a venda fecha quando a Stone confirma. O dinheiro cai na conta Stone da loja. Venda presencial não paga comissão da Restora360. O pagamento online (Asaas ou Mercado Pago) não muda.

**Situação em 22/12/2026:** código pronto e testado com uma Stone simulada (`apps/api/test/fake-stone.ts`), feita pela documentação. Nada foi testado com a Stone de verdade: ela não tem ambiente de teste, o teste é na máquina, com cartão e dinheiro reais.

## O que depende da Stone
- [ ] Cadastrar a Restora360 (GestorPec) no programa de parcerias, pelo link em <https://devcenter.stone.com.br/connect-processo-de-integracao>.
- [ ] Pedir a ativação do **Connect Stone 2.0** e o roteiro de homologação.
- [ ] Confirmar com a loja piloto: aproveita o credenciamento Stone que já tem? Em qual conta recebe?
- [ ] Confirmar a maquininha: modelo exato, aplicativo de pagamento, preço. Modelos aceitos hoje: L3, L4, Ingenico A8, Sunmi P2, T8 e D400. A P2A11 está fora da lista por enquanto.
- [ ] Perguntar se o **pedido direto** (abre sozinho na tela) será liberado. Sem isso, use a lista de pedidos.
- [ ] Preencher o roteiro de testes da Stone e receber a aprovação.

## Ligar na loja (dono)
Em **PDV > Nota fiscal, impressoras e maquininha > Maquininha integrada (Stone)**:
1. Cole a chave secreta (`sk_...`), que fica no painel da Stone em Desenvolvimento > Chaves. O sistema confere na hora e guarda cifrada.
2. Adicione a maquininha pelo número de série (etiqueta atrás).
3. "Ver dados para a Stone": cadastre no painel dela o endereço, o usuário e a senha do aviso, com os eventos `charge.paid` e `charge.refunded`. Sem o aviso também funciona, consultando a cada poucos segundos.
4. Escolha **Em homologação** para testar e **Ativa** depois da aprovação. As duas cobram de verdade.

Na máquina, o aplicativo de pagamentos precisa estar aberto em "Aguardando pagamentos".

## No caixa
- Débito ou Crédito > **Cobrar na maquininha**. A tela mostra o nome do pedido (ex.: "Caixa 0421"); abra o mesmo na máquina.
- Cartão recusado: tente outro na própria máquina, o pedido continua aberto.
- Pagou em dois cartões: cada um vira uma linha. Entrou só uma parte: "Encerrar com o que já foi pago" e receba o resto de outra forma.
- Internet caiu: aparece "Verificando". Não cobre de novo; o sistema libera quando tiver certeza de que a cobrança não saiu.
- **Estorno:** a Stone só estorna na máquina ou no portal dela. Cancele a venda no PDV e estorne na máquina; o PDV mostra a pendência até confirmar. Se estornarem sem cancelar a venda, ele também avisa.

## Roteiro do primeiro teste (Fornalha, com autorização do dono da conta)
Valores baixos (R$ 1,00) e estorno logo depois de cada um: crédito, débito, recusado, cancelar antes de pagar, dois cartões, desligar a internet no meio e estornar. Depois, dois caixas com duas máquinas.

Conferir com a Stone real: as cobranças aparecem na consulta do pedido (senão o sistema busca à parte), os campos do aviso de estorno, cartão pré-pago e voucher (a Stone pode não dizer se é débito ou crédito; aí vale a forma escolhida no caixa).

## Fica para depois
Pix e parcelamento pela Stone, conciliação de taxa e data de recebimento (API de Conciliação da Stone), impressão na máquina, salão, pedido por telefone, e a NFC-e, que sai com cartão "não integrado" (confirmar com o contador se MT exige integração).
