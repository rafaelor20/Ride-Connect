# Ride Connect

Aplicação de transporte sob demanda inspirada no Uber. O usuário informa origem e destino, visualiza a rota no mapa, compara os motoristas disponíveis com preços estimados e confirma a viagem, mantendo um histórico filtrável por motorista e data.

---

## Quick Start (30 segundos)

**Pré-requisito único:** [Docker](https://docs.docker.com/get-docker/) e [Docker Compose](https://docs.docker.com/compose/) instalados.

Não é necessário criar arquivos `.env` nem configurar chave do Google Cloud para a primeira execução:

```bash
git clone https://github.com/rafaelor20/Ride-Connect.git
cd Ride-Connect
docker compose up --build
```

Quando os containers estiverem prontos, abra **[http://localhost:8080](http://localhost:8080)** no navegador.

> Na primeira subida, o banco PostgreSQL é migrado e populado automaticamente (seed idempotente) com motoristas, corridas e uma conta de teste.

### Credenciais de teste

Você pode criar uma conta nova em `/sign-up` ou entrar diretamente com o usuário pré-cadastrado:

- **E-mail:** `user@test.com`
- **Senha:** `qwerasdf`

### Endereços de exemplo para testar rapidamente

Após fazer login, experimente estimar uma rota com um destes pares (ou use os botões de sugestão rápida na tela):

- **Origem:** `Av. Paulista, 1000, São Paulo` → **Destino:** `Parque Ibirapuera, São Paulo`
- **Origem:** `Aeroporto de Guarulhos, SP` → **Destino:** `Avenida Brigadeiro Faria Lima, São Paulo`

---

## URLs Úteis

| Serviço | URL |
| --- | --- |
| Aplicação (Front-end) | [http://localhost:8080](http://localhost:8080) |
| Cadastro de usuário | [http://localhost:8080/sign-up](http://localhost:8080/sign-up) |
| Recuperação de senha | [http://localhost:8080/forgot-password](http://localhost:8080/forgot-password) |
| Documentação da API (Swagger UI) | [http://localhost:8080/api/docs](http://localhost:8080/api/docs) |
| Especificação OpenAPI (JSON) | [http://localhost:8080/api/docs.json](http://localhost:8080/api/docs.json) |
| Health Check da API | [http://localhost:8080/api/health](http://localhost:8080/api/health) |

---

## Configuração Opcional (`.env` na raiz)

O [docker-compose.yml](./docker-compose.yml) já traz valores padrão funcionais para desenvolvimento. Caso queira alterar portas ou habilitar integrações externas, copie o modelo na raiz:

```bash
cp .env.example .env
```

Principais opções disponíveis em [.env.example](./.env.example):

- **Portas (`APP_PORT`, `POSTGRES_EXTERNAL_PORT`):** úteis caso `8080` ou `5433` já estejam em uso na sua máquina.
- **Mapas e cálculo de rotas (`GOOGLE_API_KEY`, `DEMO_MODE`):**
  - **Padrão (gratuito / sem chave):** quando `GOOGLE_API_KEY` está vazia, o back-end usa automaticamente **OpenStreetMap Nominatim + OSRM** (com fallback local determinístico/Haversine se offline).
  - **Google Maps (opcional):** para usar o Google Maps, gere uma chave no [Google Cloud Console](https://console.cloud.google.com/apis/library) com as APIs **Geocoding API** e **Distance Matrix API** habilitadas e informe em `GOOGLE_API_KEY` (com `DEMO_MODE=false`).
- **E-mail / "Esqueci minha senha" (`MAIL_*`, `FRONTEND_URL`):**
  - **Padrão (sem SMTP):** quando `MAIL_HOST` está vazio, o back-end registra o link e o token de redefinição diretamente nos logs do container (`docker compose logs -f node`), permitindo testar todo o fluxo sem servidor de e-mail.
  - **SMTP real (opcional):** configure `MAIL_HOST`, `MAIL_PORT`, `MAIL_USER`, `MAIL_PASSWORD`, `MAIL_FROM` e `FRONTEND_URL`.

---

## Desenvolvimento Local (sem Docker completo)

Requer **Node.js 20** (definido em [.nvmrc](./.nvmrc) — execute `nvm use` se utilizar nvm).

### 1. Subir apenas o PostgreSQL

```bash
docker compose up -d postgres
```

O banco ficará acessível localmente em `localhost:5433`.

### 2. Rodar o Back-end

```bash
cd back-end
cp .env.local .env
npm ci
npx prisma generate
npx prisma migrate deploy
npm run seed
npm run dev
```

A API sobe em `http://localhost:5000` (Swagger em `http://localhost:5000/docs` — selecione `http://localhost:5000` no seletor de servidores).

### 3. Rodar o Front-end (em outro terminal)

```bash
cd front-end
cp .env.example .env
npm ci
npm run dev
```

O Vite inicia o front-end apontando para `http://localhost:5000` (conforme `front-end/.env.example`).

### 4. Rodar os testes automatizados (Back-end)

Certifique-se de que o PostgreSQL está rodando e crie o banco de testes `ride-connect-test` uma única vez:

```bash
docker compose exec postgres psql -U postgres -d postgres -c 'CREATE DATABASE "ride-connect-test";'
```

Aplique as migrations no banco de testes e execute a suíte Jest:

```bash
cd back-end
DATABASE_URL="postgresql://postgres:root@localhost:5433/ride-connect-test?schema=public" npx prisma migrate deploy
npm test
```

---

## Build do APK Android (Capacitor — Celular Real na Rede Doméstica)

O front-end está configurado com **Capacitor 7** (`front-end/android/`) e pode ser empacotado em um APK instalável diretamente no celular Android via Docker (sem precisar instalar Android Studio, JDK 21 ou Android SDK localmente).

### 1. Gerar o APK

Na raiz do projeto, execute:

```bash
./build-apk.sh
```

O script detecta automaticamente o IP da sua máquina na rede doméstica (ex.: `192.168.1.155`), embute `http://<IP_LOCAL>:8080/api` no app e salva o APK pronto em:

- `front-end/apk/ride-connect-debug.apk`

Se preferir informar o IP ou a URL manualmente (por exemplo, se estiver usando outra porta):

```bash
./build-apk.sh 192.168.1.155
# ou
./build-apk.sh http://192.168.1.155:8080/api
```

### 2. Testar no celular real

1. Suba o back-end/Nginx no Docker na sua máquina: `docker compose up -d`.
2. Conecte o celular na **mesma rede Wi-Fi** da máquina onde o Docker está rodando.
3. Garanta que a porta `8080` (ou `APP_PORT`) esteja liberada no firewall do sistema operacional.
4. Transfira `front-end/apk/ride-connect-debug.apk` para o celular e toque para instalar (habilitando *"Instalar apps desconhecidos"* se o Android solicitar).
5. Abra o app **Ride Connect** e entre com `user@test.com` / `qwerasdf`.

> **Nota sobre HTTP local:** o projeto Android já vem configurado com `androidScheme: "http"` e `usesCleartextTraffic="true"` para permitir comunicação com o Docker na rede doméstica sem erro de Mixed Content. Para publicação em produção, utilize HTTPS com domínio público.

---

## Comandos Úteis

```bash
# Subir em segundo plano (detached)
docker compose up -d --build

# Acompanhar logs da API (exibe o modo de mapas e links de "Esqueci minha senha" sem SMTP)
docker compose logs -f node

# Verificar status e healthchecks dos containers
docker compose ps

# Parar containers mantendo os dados do banco
docker compose down

# Reset completo (apaga volume do banco, recria migrations e executa seed do zero)
docker compose down -v && docker compose up --build
```

> Em Linux/macOS você também pode usar o atalho `./reset-containers.sh` para executar o reset completo.

---

## Testes de carga

A suíte de carga usa k6 e pode ser executada sobre o mesmo ambiente Docker Compose:

```bash
docker compose -f docker-compose.yml -f docker-compose.load.yml \
  --profile load-test run --rm k6
```

Os cenários incluem health check, autenticação, consulta de corridas, estimativa, confirmação e fluxo misto. Consulte [load-tests/README.md](./load-tests/README.md) para perfis, métricas, comparação entre implementações e execução futura em Kubernetes.

---

## Arquitetura do Projeto

- `back-end/` — API REST em Node.js + TypeScript + Express + Prisma + PostgreSQL + Swagger.
- `front-end/` — SPA em React + Vite + Styled Components + Leaflet (mapa interativo com OpenStreetMap e OSRM).
- `nginx/` — Build multi-stage do front-end + servidor Nginx fazendo proxy reverso de `/api/` para o back-end.
