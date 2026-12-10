# Plano de Melhorias de Onboarding — Ride Connect

## Objetivo

Tornar a primeira execução do projeto **Ride Connect** simples, previsível e praticamente "zero-config" para qualquer pessoa que não conheça o repositório, reduzindo o fluxo inicial para:

```bash
git clone <repo>
cd Ride-Connect
docker compose up --build
```

Ao final de todas as tasks, a aplicação deve subir completa em `http://localhost:8080` (em Linux, macOS e Windows), já com banco migrado e populado com dados de teste, sem exigir configuração manual de múltiplos `.env` nem criação obrigatória de conta/chave no Google Cloud.

---

## Regras de Execução

1. **Implemente uma task por vez**, seguindo a ordem numérica abaixo (tasks posteriores se apoiam nas anteriores).
2. **Não pule a etapa de teste**: após cada implementação, execute todos os passos da seção **"Como testar / Critérios de aceite"** daquela task.
3. **Mantenha compatibilidade**: preserve os testes automatizados existentes do back-end (`npm test`) e o fluxo de desenvolvimento local (`npm run dev`).
4. **Atualize o status**: marque o checkbox da task como `[x]` somente após todos os critérios de aceite passarem.
5. **Pare e reporte** ao final de cada task (ou caso algum teste falhe), resumindo o que foi alterado e o resultado da verificação antes de iniciar a próxima.

---

## Checklist de Progresso

- [desisti desta task] **Task 1:** Corrigir `DATABASE_URL` nos arquivos `.env.*` do back-end
- [x] **Task 2:** Tornar `prisma/seed.ts` idempotente e automatizar o seed na inicialização
- [x] **Task 3:** Implementar modo Demo / Fallback gratuito para cálculo de rotas sem `GOOGLE_API_KEY`
- [x] **Task 4:** Simplificar variáveis de ambiente para "zero-config" no Docker e `/api` relativo no front-end
- [x] **Task 5:** Simplificar arquitetura Docker Compose (fundir front-end no Nginx + `healthcheck` no back-end)
- [x] **Task 6:** Versionar `package-lock.json` e usar `npm ci` nos Dockerfiles
- [x] **Task 7:** Corrigir Swagger (`/docs`) no Docker e facilitar "Esqueci minha senha" sem SMTP em dev
- [x] **Task 8:** Atualizar documentação (`README.md`, `front-end/README.md`, `.nvmrc`) e limpar arquivos legados
- [x] **Task 9:** Validação final ponta a ponta simulando um clone limpo

---

## Tasks Detalhadas

### [desisti desta task] Task 1: Corrigir `DATABASE_URL` nos arquivos `.env.*` do back-end

**Problema atual:**
- Os arquivos `back-end/.env.example`, `back-end/.env.compose`, `back-end/.env.local` e `back-end/.env.test` definem `DATABASE_URL=postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}?schema=public`.
- O `env_file` do Docker Compose **não expande** `${VAR}`, injetando a string literal no container.
- O Prisma CLI (`npx prisma migrate deploy` em `back-end/Dockerfile` e `npx prisma migrate reset` em `docker-compose.dbreset.yml`) roda antes da aplicação Node (e antes do fallback de `back-end/src/config/envs.ts`), falhando ao tentar conectar com `${POSTGRES_USER}` literal.

**O que implementar:**
- Substituir a interpolação `${...}` pela URL já resolvida em:
  - `back-end/.env.example` (`postgresql://postgres:root@postgres:5432/ride-connect?schema=public`)
  - `back-end/.env.compose` (`postgresql://postgres:root@postgres:5432/ride-connect?schema=public`)
  - `back-end/.env.local` (`postgresql://postgres:root@localhost:5433/ride-connect?schema=public`)
  - `back-end/.env.test` (`postgresql://postgres:root@localhost:5433/ride-connect-test?schema=public`)
- Manter compatibilidade com `back-end/src/config/envs.ts`.

**Como testar / Critérios de aceite:**
1. Copiar `back-end/.env.example` para `back-end/.env` e `front-end/.env.example` para `front-end/.env`.
2. Subir do zero com `docker compose down -v && docker compose up -d --build`.
3. Verificar nos logs do container `ride_connect_node` (`docker compose logs node`) que `npx prisma migrate deploy` executou sem erro de parse/conexão e que o servidor iniciou na porta `5000`.
4. Confirmar que `curl -f http://localhost:8080/api/health` retorna `OK!`.

---

### [x] Task 2: Tornar `prisma/seed.ts` idempotente e automatizar o seed na inicialização

**Problema atual:**
- O comando principal do README (`docker compose up -d --build`) roda apenas `npx prisma migrate deploy && npm run start` (em `back-end/Dockerfile`), deixando o banco sem o usuário de teste (`user@test.com`) e sem motoristas na tabela `Driver`.
- O `back-end/prisma/seed.ts` cria registros com `.create()` direto; se executado mais de uma vez, falha por violação de unicidade (`email` único em `Customer`) ou duplica motoristas/corridas.

**O que implementar:**
- Tornar `back-end/prisma/seed.ts` idempotente:
  - Verificar no início se os dados base já existem (ex.: checar se `user@test.com` ou motoristas já existem no banco; se já existirem, registrar log informativo e encerrar com código `0` sem duplicar nada).
- Garantir que o seed possa rodar também no stage `runner` da imagem Docker (compilando o seed no build ou mantendo o necessário para executá-lo sem depender do `docker-compose.dbreset.yml`).
- Executar o seed automaticamente após `npx prisma migrate deploy` no startup do `back-end` (ex.: `npx prisma migrate deploy && npm run seed:prod && npm run start` ou equivalente).

**Como testar / Critérios de aceite:**
1. Limpar volumes e subir normalmente: `docker compose down -v && docker compose up -d --build`.
2. Verificar nos logs de `node` que as migrations e o seed rodaram com sucesso.
3. Testar login com `user@test.com` / `qwerasdf` via interface (`http://localhost:8080`) ou API (`POST http://localhost:8080/api/auth/sign-in`) e confirmar retorno `200` com token JWT.
4. Reiniciar o container `node` (`docker compose restart node`) e verificar que:
   - O container sobe sem erro;
   - Os motoristas e corridas **não foram duplicados** no banco.

---

### [x] Task 3: Implementar modo Demo / Fallback gratuito para cálculo de rotas sem `GOOGLE_API_KEY`

**Problema atual:**
- Em `back-end/src/services/ride-service/index.ts`, `rideEstimate` exige uma `GOOGLE_API_KEY` ativa com **Geocoding API** e **Distance Matrix API** (apesar de o README mencionar incorretamente Routes/Directions API).
- Quem clona o projeto sem conta no Google Cloud não consegue testar o fluxo principal, embora o mapa no front-end (`front-end/src/components/RouteMap.jsx`) já funcione 100% grátis com Leaflet + CartoDB + OSRM.
- Quando a chave está ausente ou inválida, `originGeo.data.results[0]` lança erro genérico difícil de entender.

**O que implementar:**
- Criar uma detecção clara para quando `GOOGLE_API_KEY` estiver ausente, vazia ou igual ao placeholder (`sua_chave_google_aqui`) — ou quando uma variável explícita como `MAPS_PROVIDER=free` / `DEMO_MODE=true` estiver ativa.
- Nesse modo padrão gratuito/demo:
  - Geocodificar origem e destino via Nominatim (OpenStreetMap, com header `User-Agent` apropriado) e calcular distância/duração via OSRM (`https://router.project-osrm.org/route/v1/driving/...`) — com fallback determinístico/Haversine caso o serviço externo esteja indisponível ou em ambientes sem rede externa.
  - Logar no console do servidor uma mensagem clara indicando que o back-end está rodando em **modo gratuito/demo (OSM/OSRM)** e que é possível configurar `GOOGLE_API_KEY` para usar o Google Maps.
- Quando `GOOGLE_API_KEY` válida estiver configurada:
  - Manter o comportamento atual com Google Maps;
  - Melhorar o tratamento de erro caso o Google retorne `REQUEST_DENIED`, `ZERO_RESULTS` ou resultados vazios, exibindo mensagem clara mencionando as APIs necessárias (**Geocoding API** e **Distance Matrix API**).
- Preservar os testes existentes em `back-end/tests/` (verificando se algum teste mocka `@googlemaps/google-maps-services-js` e garantindo que continue passando).

**Como testar / Critérios de aceite:**
1. Garantir que `GOOGLE_API_KEY` está vazia ou com `sua_chave_google_aqui`.
2. Subir a aplicação, fazer login com `user@test.com` / `qwerasdf`.
3. Estimar uma corrida entre dois endereços reais (ex.: `Avenida Paulista, 1000, São Paulo` -> `Parque Ibirapuera, São Paulo`).
4. Confirmar que:
   - A estimativa retorna coordenadas válidas, distância, duração e lista de motoristas ordenados por preço;
   - O mapa renderiza a rota corretamente no front-end;
   - É possível selecionar um motorista, confirmar a corrida e vê-la no histórico.
5. Executar a suíte de testes do back-end (`npm test`) e confirmar que todos os testes passam.

---

### [x] Task 4: Simplificar variáveis de ambiente para "zero-config" no Docker e `/api` relativo no front-end

**Problema atual:**
- Existem muitos arquivos `.env.*` espalhados (`/.env.example`, `back-end/.env.*`, `front-end/.env.*`), e o `docker-compose.yml` exige que `back-end/.env` e `front-end/.env` existam previamente.
- No `front-end/Dockerfile`, o Vite embute `VITE_API_BASE_URL` em **tempo de build**, tornando inútil o `env_file: front-end/.env` no runtime do `docker-compose.yml`.

**O que implementar:**
- Em `front-end/src/services/api.js`, alterar o valor padrão de `baseURL` para `'/api'` (relativo à origem servida pelo Nginx), mantendo o suporte a `import.meta.env.VITE_API_BASE_URL` para desenvolvimento local (`http://localhost:5000`).
- No `docker-compose.yml`:
  - Definir valores padrão seguros de desenvolvimento direto em `environment:` usando a sintaxe `${VAR:-default}` (para `POSTGRES_*`, `DATABASE_URL`, `PORT`, `JWT_SECRET`, `GOOGLE_API_KEY`, `FRONTEND_URL`, etc.).
  - Permitir que o usuário opcionalmente crie um **único `.env` na raiz** para sobrescrever apenas o que desejar (ex.: `GOOGLE_API_KEY`), sem que a ausência de `.env` quebre o `docker compose up`.
- Transformar o `.env.example` da raiz em um arquivo `.env` válido e enxuto (comentando claramente o que é opcional e deixando os defaults funcionais), removendo duplicações desnecessárias entre `.env.example` e `.env.compose` onde fizer sentido.

**Como testar / Critérios de aceite:**
1. Remover temporariamente `back-end/.env`, `front-end/.env` e `.env` da raiz (simulando um repositório recém-clonado).
2. Executar `docker compose down -v && docker compose up -d --build`.
3. Confirmar que **nenhum erro de arquivo `.env` ausente** ocorre.
4. Acessar `http://localhost:8080`, fazer login e confirmar no DevTools (aba Network) que as chamadas vão para `/api/...` e retornam sucesso.
5. Opcionalmente, criar um `.env` na raiz alterando uma variável (ex.: `APP_PORT=8081` ou `JWT_SECRET`) e confirmar que a sobrescrita funciona.

---

### [x] Task 5: Simplificar arquitetura Docker Compose (fundir front-end no Nginx + `healthcheck` no back-end)

**Problema atual:**
- O serviço `react` em `docker-compose.yml` apenas copia arquivos para o volume `react-volume` e encerra (`Exited (0)`), confundindo quem roda `docker compose ps` e podendo gerar race condition com o Nginx.
- O Nginx sobe antes do `node` estar realmente aceitando conexões (sem `healthcheck`), causando `502 Bad Gateway` nos primeiros segundos.
- O fluxo atual ainda carrega `docker-compose.dbreset.yml` e `reset-containers.sh` (script bash incompatível com Windows/PowerShell).

**O que implementar:**
- Refatorar `nginx/Dockerfile` (ou `front-end/Dockerfile` com contexto adequado no `docker-compose.yml`) para um **multi-stage build único**:
  - Stage 1 (`node:20-alpine`): instala dependências e compila o `front-end` (`npm run build`);
  - Stage 2 (`nginx:mainline-alpine`): copia `nginx/nginx.conf` e o `/app/dist` direto para `/var/www/html`.
- Remover o serviço `react` e o volume `react-volume` do `docker-compose.yml` (ficam apenas 3 serviços rodando: `postgres`, `node` e `nginx`).
- Adicionar `healthcheck` ao serviço `node` no `docker-compose.yml` usando o endpoint `GET /health` com Node nativo (sem precisar instalar `curl`):
  - Ex.: `node -e "fetch('http://localhost:5000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"`
- Configurar `depends_on` do `nginx` aguardando `node` com `condition: service_healthy`.
- Avaliar se `docker-compose.dbreset.yml` e `reset-containers.sh` ainda são necessários; se forem mantidos apenas como utilitário de reset destrutivo, atualizá-los para não duplicarem builds nem dependerem do serviço `react` — ou substituí-los por uma instrução simples no README (`docker compose down -v && docker compose up --build`).

**Como testar / Critérios de aceite:**
1. Rodar `docker compose down -v && docker compose up -d --build`.
2. Executar `docker compose ps` e verificar que apenas `postgres`, `node` e `nginx` existem, todos com status `Up` (e `healthy` onde aplicável) — nenhum container `Exited`.
3. Acessar `http://localhost:8080` imediatamente após o término do comando `up -d` e verificar que a página carrega sem erro `502` e que login/estimativa/histórico funcionam normalmente.
4. Testar navegação em rotas SPA (ex.: abrir diretamente `http://localhost:8080/sign-up` e recarregar a página) para garantir que o fallback `try_files` do Nginx continua funcionando.

---

### [x] Task 6: Versionar `package-lock.json` e usar `npm ci` nos Dockerfiles

**Problema atual:**
- O `.gitignore` da raiz ignora `package-lock.json`.
- Os Dockerfiles usam `npm install`, o que deixa o build mais lento e vulnerável a quebras futuras por atualizações de dependências transitivas (especialmente porque o back-end usa versões mais antigas como TypeScript 4.2 + Prisma 4.16).

**O que implementar:**
- Remover `package-lock.json` do `.gitignore`.
- Gerar/atualizar `back-end/package-lock.json` e `front-end/package-lock.json` compatíveis com Node 20.
- Trocar `RUN npm install` por `RUN npm ci` nos Dockerfiles do back-end e do front-end/nginx.

**Como testar / Critérios de aceite:**
1. Verificar com `git status` que `back-end/package-lock.json` e `front-end/package-lock.json` não estão ignorados.
2. Rodar `docker compose build --no-cache` e confirmar que `npm ci` completa sem erros tanto no back-end quanto no front-end.
3. Subir os containers e confirmar que aplicação e API funcionam normalmente.

---

### [x] Task 7: Corrigir Swagger (`/docs`) no Docker e facilitar "Esqueci minha senha" sem SMTP em dev

**Problema atual:**
- `back-end/src/config/swagger.ts` define `servers: [{ url: 'http://localhost:5000' }]` e `apis: ['./src/routers/*.ts']`.
- No stage `runner` do `back-end/Dockerfile`, a pasta `src/` não é copiada (apenas `dist/`), então `/docs` via Docker (`http://localhost:8080/api/docs`) fica sem endpoints documentados, e o "Try it out" tenta chamar `localhost:5000` (que não está exposto no `docker-compose.yml`).
- Em `back-end/src/services/authentication-service/index.ts`, `forgotPassword` tenta enviar e-mail via `nodemailer` mesmo quando `MAIL_HOST` está vazio, falhando para quem testa localmente sem SMTP.

**O que implementar:**
- No Swagger (`back-end/src/config/swagger.ts` e `back-end/Dockerfile`):
  - Configurar `servers` de forma compatível com Docker (`/api`) e dev local (`http://localhost:5000`), ou usar URL relativa;
  - Garantir que os endpoints apareçam no Swagger também dentro do Docker (ex.: copiando apenas `./src/routers` ou gerando o JSON OpenAPI durante o build).
- No serviço de e-mail (`back-end/src/services/email-service/index.ts` ou `authentication-service/index.ts`):
  - Se `MAIL_HOST` não estiver configurado (e fora de produção real, ou em modo dev/demo), em vez de quebrar com erro de SMTP, logar o assunto, destinatário e link/código de redefinição de senha no console do container para que o desenvolvedor possa testar o fluxo completo de recuperação de senha facilmente.

**Como testar / Critérios de aceite:**
1. Subir via Docker Compose e acessar `http://localhost:8080/api/docs`.
2. Confirmar que todos os endpoints (`Authentication`, `Users`, `Rides`) aparecem listados no Swagger UI e que testar uma rota (ex.: `/auth/sign-in`) pelo botão **"Try it out"** funciona.
3. Na tela de "Esqueci minha senha" (`http://localhost:8080/forgot-password`), informar `user@test.com` sem configurar SMTP:
   - Confirmar que a requisição não falha com erro 500;
   - Verificar em `docker compose logs node` que o link/código de reset foi impresso claramente e funciona para redefinir a senha.

---

### [x] Task 8: Atualizar documentação (`README.md`, `front-end/README.md`, `.nvmrc`) e limpar arquivos legados

**Problema atual:**
- O `README.md` ainda pede vários passos manuais, lista a API errada do Google Cloud, não documenta o Swagger, não documenta o modo de desenvolvimento local (sem Docker completo) e não indica a versão do Node.
- `front-end/README.md` ainda é o template padrão do Vite.
- `.github/workflows/pr.yml` referencia um banco `coin_manager` e um `docker-compose-test.yml` que não existe no repositório.

**O que implementar:**
- Reescrever o `README.md` com foco em clareza para quem nunca viu o projeto:
  - **Quick Start (30 segundos):** `git clone` + `docker compose up --build` + acesso em `http://localhost:8080`;
  - **Credenciais de teste** (`user@test.com` / `qwerasdf`) + **endereços de exemplo** prontos para copiar e colar na estimativa;
  - **URLs úteis:** Aplicação (`http://localhost:8080`), API Health (`http://localhost:8080/api/health`), Swagger (`http://localhost:8080/api/docs`);
  - **Configuração opcional:** explicar o modo Demo gratuito padrão e como habilitar Google Maps (**Geocoding API** + **Distance Matrix API**) e SMTP no `.env` da raiz;
  - **Desenvolvimento local (sem Docker completo):** versão do Node (20), como subir só o Postgres (`docker compose up -d postgres`), rodar `npm run dev` no back-end e no front-end e rodar os testes (`npm test`);
  - **Comandos úteis:** como resetar o banco (`docker compose down -v && docker compose up --build`) e ver logs.
- Adicionar arquivo `.nvmrc` na raiz com `20`.
- Atualizar `front-end/README.md` com instruções concisas do front-end (ou apontando para o `README.md` principal).
- Corrigir ou remover o arquivo desatualizado `.github/workflows/pr.yml` (remover referências a `coin_manager` e `docker-compose-test.yml` inexistente).

**Como testar / Critérios de aceite:**
1. Ler o `README.md` do início ao fim como se fosse um novo usuário e conferir se todos os caminhos, URLs, portas, nomes de variáveis e comandos batem 100% com o projeto atual.
2. Verificar que não há mais referências quebradas a `coin_manager`, `docker-compose-test.yml`, `front-end/.env.local` inexistente ou `Routes API`.

---

### [x] Task 9: Validação final ponta a ponta simulando um clone limpo

**Objetivo:**
Confirmar que uma pessoa que nunca viu o projeto consegue rodar tudo de primeira seguindo apenas o `README.md`.

**Como testar / Critérios de aceite:**
1. Garantir que não existem arquivos `.env` locais não versionados atrapalhando o teste (ou testar em uma cópia limpa do repositório em outro diretório).
2. Executar exatamente os comandos do **Quick Start** do `README.md` (sem passos extras).
3. Validar o fluxo completo no navegador (`http://localhost:8080`):
   - Login com `user@test.com` / `qwerasdf`;
   - Criar uma nova conta em `/sign-up` e fazer login;
   - Estimar corrida com endereços reais e visualizar rota no mapa;
   - Escolher motorista e confirmar corrida;
   - Consultar histórico geral e filtrado por motorista;
   - Acessar o Swagger em `http://localhost:8080/api/docs`;
   - Testar "Esqueci minha senha" e confirmar link nos logs.
4. Validar o reset limpo (`docker compose down -v && docker compose up -d --build`) e confirmar que tudo volta a funcionar sem intervenção manual.
5. Executar os testes automatizados do back-end (`npm test`) e o lint (`npm run lint`) no back-end e front-end para garantir zero regressões.
