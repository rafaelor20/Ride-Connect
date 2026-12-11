# Testes de carga

A suíte usa [k6](https://k6.io/) e executa os cenários contra o Nginx, reproduzindo o caminho usado pelo frontend.

## Pré-requisitos

- Docker
- Docker Compose
- Aplicação iniciada com o arquivo de carga

## Execução

Suba a aplicação e execute o cenário smoke:

```bash
docker compose -f docker-compose.yml -f docker-compose.load.yml \
  --profile load-test run --rm k6
```

O cenário padrão é `health`. Para escolher outro cenário:

```bash
LOAD_TEST_SCENARIO=ride-read docker compose \
  -f docker-compose.yml -f docker-compose.load.yml \
  --profile load-test run --rm k6
```

Cenários disponíveis:

- `health`: disponibilidade do endpoint de saúde;
- `authentication`: autenticação por requisição;
- `ride-read`: consulta das corridas autenticadas;
- `ride-estimate`: estimativa de rota;
- `ride-confirm`: criação de corridas;
- `mixed`: 10% autenticação, 50% leitura, 30% estimativa e 10% escrita.

Perfis disponíveis:

```bash
# 1 a 5 usuários por 40 segundos
LOAD_TEST_PROFILE=smoke

# 10 a 100 usuários por aproximadamente 3 minutos
LOAD_TEST_PROFILE=baseline

# 25 a 300 usuários por aproximadamente 4 minutos
LOAD_TEST_PROFILE=stress
```

Exemplo:

```bash
LOAD_TEST_SCENARIO=mixed LOAD_TEST_PROFILE=baseline docker compose \
  -f docker-compose.yml -f docker-compose.load.yml \
  --profile load-test run --rm k6
```

## Dados

O usuário padrão é `user@test.com` com senha `qwerasdf`, criado pelo seed da aplicação. O cenário `ride-confirm` cria origens, destinos e corridas; use um banco descartável ou restaure o ambiente após testes intensivos:

```bash
docker compose down -v
docker compose -f docker-compose.yml -f docker-compose.load.yml up --build -d
```

O `LOAD_TEST_MODE=true` evita chamadas externas ao Nominatim, OSRM e Google Maps durante a estimativa. Ele usa coordenadas e rota determinísticas, permitindo comparar a aplicação sem depender de limites ou disponibilidade externos.

## Métricas

O k6 reporta:

- requisições por segundo;
- taxa de erro;
- latência média;
- p95 e p99;
- duração por endpoint;
- usuários ativos.

Os thresholds padrão exigem:

- taxa de erro inferior a 1%;
- p95 inferior a 500 ms.

Para comparação confiável, registre também o uso de CPU, memória, conexões do PostgreSQL e reinicializações dos containers:

```bash
docker stats
docker compose logs node postgres nginx
docker compose exec postgres psql -U postgres -d ride-connect \
  -c 'SELECT count(*) AS connections FROM pg_stat_activity;'
```

## Comparando implementações

Execute cada variante com o mesmo cenário, perfil, banco e duração. Registre:

- versão do código;
- número de réplicas;
- limites de CPU e memória;
- configuração do PostgreSQL;
- presença de cache;
- resultado do k6;
- métricas dos containers e do banco.

Exemplo com uma réplica:

```bash
docker compose -f docker-compose.yml -f docker-compose.load.yml up -d --scale node=1
```

Exemplo com duas réplicas:

```bash
docker compose -f docker-compose.yml -f docker-compose.load.yml up -d --scale node=2
```

## Kubernetes

Os scripts são independentes do Docker Compose. Para Kubernetes, mantenha os mesmos arquivos em um ConfigMap ou imagem, configure `BASE_URL` com a URL pública da aplicação e execute o k6 como Job:

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: ride-connect-load-test
spec:
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: k6
          image: grafana/k6:2.4.0
          env:
            - name: BASE_URL
              value: http://ride-connect-api/api
            - name: LOAD_TEST_PROFILE
              value: baseline
          command:
            - k6
            - run
            - /scripts/scenarios/mixed.js
          volumeMounts:
            - name: scripts
              mountPath: /scripts
      volumes:
        - name: scripts
          configMap:
            name: ride-connect-load-tests
```
