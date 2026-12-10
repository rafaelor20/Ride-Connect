#!/bin/bash
set -e

echo "=== [1/2] Parando containers anteriores e limpando volumes ==="
docker compose down -v --remove-orphans

echo "=== [2/2] Reconstruindo e iniciando aplicacao (PostgreSQL, Node, Nginx + Frontend) ==="
docker compose up -d --build

echo ""
echo "=========================================================================="
echo "  Ride Connect reiniciado com sucesso!"
echo "  Status dos containers:"
docker compose ps
echo ""
echo "  Acesse a aplicacao em: http://localhost:${APP_PORT:-8080}"
echo "  Credenciais de teste do seed:"
echo "    - Email: user@test.com"
echo "    - Senha: qwerasdf"
echo "=========================================================================="
