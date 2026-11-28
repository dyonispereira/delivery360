# Piloto de roteirização em Mato Grosso

Uma instância OSRM atende Cuiabá, Várzea Grande, Nova Mutum, Lucas do Rio Verde, Sorriso e Sinop. A imagem usa o recorte Centro-Oeste da Geofabrik e o perfil de carro do OSRM. A imagem base é fixada por digest. Cada nova construção pode incorporar uma versão nova do mapa.

## Teste local

Na raiz do repositório, com o Docker iniciado:

```sh
docker build -t delivery360-osrm-mt infra/osrm
docker run -d --name delivery360-osrm-mt -p 127.0.0.1:5001:5000 delivery360-osrm-mt
node infra/osrm/check-mt.mjs http://127.0.0.1:5001
```

A porta 5001 permite manter o teste do Rio na porta 5000. Na API local, use `DELIVERY_ROUTING_URL=http://127.0.0.1:5001` e reinicie o processo para testar o painel com o mapa de MT.

## Render

1. Crie um **Private Service** Docker na mesma região e no mesmo workspace da API, usando este repositório.
2. Use `infra/osrm` como contexto Docker e `infra/osrm/Dockerfile` como Dockerfile, ambos relativos à raiz do repositório. O processo do contêiner escuta na porta 5000. A construção baixa e processa o recorte, e a imagem final carrega apenas os dados de roteamento.
3. Copie o endereço interno do serviço em **Connect → Internal**. Na API do Delivery360, defina `DELIVERY_ROUTING_URL=http://<endereço-interno>:5000`, incluindo a porta uma única vez, e faça o deploy da API.
4. Em um ambiente na rede privada do Render, execute `node infra/osrm/check-mt.mjs <URL-interna-do-OSRM>`. Cada registro da tabela deve mostrar OK.
5. Em cada cidade, valide no Delivery360 um pedido com destino confirmado e um motoboy com GPS recente. Confira a linha contínua pelas ruas, o rastreio no link do cliente e a atualização da próxima parada depois de confirmar a entrega. Na PWA, também confira a retomada ao voltar de outro aplicativo.

O teste automatizado usa apenas coordenadas públicas e valida o cálculo de rota. A etapa em loja depende de pedidos de teste, pontos e aparelhos da operação.

Dados de ruas de [OpenStreetMap](https://www.openstreetmap.org/copyright), distribuídos pela [Geofabrik](https://download.geofabrik.de/south-america/brazil/centro-oeste.html).
