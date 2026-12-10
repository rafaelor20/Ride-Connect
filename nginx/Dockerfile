# ==============================================================================
# Stage 1: Build do Frontend com Node.js (Builder)
# ==============================================================================
FROM node:20-alpine AS frontend-builder

WORKDIR /app

COPY front-end/package*.json ./
RUN npm install

COPY front-end/ ./
RUN npm run build

# ==============================================================================
# Stage 2: Nginx servindo Frontend + Proxy Reverso da API (Runner)
# ==============================================================================
FROM nginx:mainline-alpine AS runner

RUN rm /etc/nginx/conf.d/default.conf

COPY nginx/nginx.conf /etc/nginx/conf.d/nginx.conf
COPY --from=frontend-builder /app/dist /var/www/html

EXPOSE 80
