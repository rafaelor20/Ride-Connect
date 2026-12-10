# Ride Connect — Front-end

Interface web do **Ride Connect**, construída com **React**, **Vite**, **Styled Components** e **Leaflet**.

> Para rodar o projeto completo via Docker (recomendado), consulte o [README.md principal](../README.md).

## Desenvolvimento Local

Requer **Node.js 20** (`nvm use` na raiz do projeto) e o back-end rodando em `http://localhost:5000`.

```bash
cp .env.example .env
npm ci
npm run dev
```

## Scripts Disponíveis

- `npm run dev` — inicia o servidor de desenvolvimento do Vite com HMR.
- `npm run build` — gera o build de produção em `dist/`.
- `npm run preview` — pré-visualiza o build de produção localmente.
- `npm run lint` — executa o ESLint no projeto.

## Variáveis de Ambiente

- `VITE_API_BASE_URL`: URL base da API.
  - Em desenvolvimento local (`front-end/.env.example`): `http://localhost:5000`.
  - No Docker Compose via Nginx: não é necessário criar `.env`, pois o padrão em `src/services/api.js` é `/api` (relativo à origem).
