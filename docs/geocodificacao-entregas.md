# Localizar endereços no mapa de entregas

A partir de um pedido pago ou em operação, a API procura o destino em segundo plano. Pedidos pendentes antigos entram na mesma fila. A busca usa rua, número, cidade/UF e, quando informado, CEP. A zona de entrega ajuda a escolher o bairro quando o serviço retorna mais de um candidato.

## Configurar a API

- Informe a cidade e a UF na loja. Por exemplo, `Sinop - MT`.
- Defina `DELIVERY_GEOCODING_URL` para a URL completa de um endpoint de busca compatível com Nominatim. Por exemplo, `http://geocodificador-interno:8080/search`. Use um serviço próprio ou contratado que permita o armazenamento do resultado.
- Mantenha `DELIVERY_ROUTING_URL` com a URL-base do OSRM. O OSRM calcula trajetos entre coordenadas. O geocodificador encontra as coordenadas do endereço.
- Aplique as migrações e reinicie a API. Sem o geocodificador configurado, o painel continua permitindo marcar os pontos manualmente.

A fila não usa o hospedeiro público da OpenStreetMap Foundation. A chamada envia somente os campos de endereço necessários para a pesquisa. O mapa registra um ponto quando rua, número, município e CEP informado conferem e o resultado não é ambíguo. Se o ponto exigir conferência, dono e gerente podem ajustá-lo no mapa. Uma busca em andamento não sobrescreve um ponto marcado manualmente.

Para o piloto de Mato Grosso, faça um pedido de teste em cada cidade, confirme o pino no endereço e confira se a rota por ruas aparece depois que o motoboy compartilhar uma posição recente. Pinos afastados da malha de ruas não são tratados como rota confirmada.

## Taxa por distância: conferência do endereço

Na taxa por distância, a localização vem do celular do cliente e pode ser forjada (por exemplo, mandando as coordenadas da própria loja para pagar a faixa mais barata). Com `DELIVERY_GEOCODING_URL` ligado, a API localiza o endereço escrito ao criar o pedido: se o ponto enviado estiver a mais de 1 km dele, a taxa e o destino do motoboy seguem o endereço escrito.

- A busca é exata. Para um CEP errado ou um número como "100A" não escaparem, ela tenta de novo sem o CEP e só com os números do número da casa.
- Endereço que o mapa não acha: vale o ponto enviado, mas o histórico do pedido avisa a loja ("confira antes de despachar").
- A prévia da taxa no checkout faz a mesma conferência quando rua e número já estão preenchidos.
- Sem o geocodificador, vale o ponto enviado.
