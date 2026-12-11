#!/bin/bash
set -e

APP_PORT="${APP_PORT:-8080}"
OUTPUT_DIR="front-end/apk"
OUTPUT_APK="${OUTPUT_DIR}/ride-connect-debug.apk"
IMAGE_NAME="ride-connect-android-builder"

detect_lan_ip() {
  if command -v ip >/dev/null 2>&1; then
    ip route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if ($i=="src") {print $(i+1); exit}}'
  fi
}

if [ -n "$1" ]; then
  case "$1" in
    http://*|https://*)
      API_URL="$1"
      ;;
    *)
      API_URL="http://$1:${APP_PORT}/api"
      ;;
  esac
else
  LAN_IP="$(detect_lan_ip)"
  if [ -z "$LAN_IP" ]; then
    echo "Erro: nao foi possivel detectar o IP da rede local automaticamente."
    echo "Uso: ./build-apk.sh <IP_LOCAL_OU_URL_API>"
    echo "Exemplo: ./build-apk.sh 192.168.1.155"
    echo "Exemplo: ./build-apk.sh http://192.168.1.155:8080/api"
    exit 1
  fi
  API_URL="http://${LAN_IP}:${APP_PORT}/api"
fi

echo "=========================================================================="
echo "  Ride Connect - Build do APK Android (Capacitor)"
echo "  API embutida no APK: ${API_URL}"
echo "=========================================================================="
echo ""
echo "=== [1/2] Compilando front-end e gerando APK via Docker (Android SDK 35 + JDK 21) ==="
docker build \
  -f front-end/Dockerfile.android \
  --build-arg "VITE_API_BASE_URL=${API_URL}" \
  -t "${IMAGE_NAME}" \
  ./front-end

echo ""
echo "=== [2/2] Extraindo APK para ${OUTPUT_APK} ==="
mkdir -p "${OUTPUT_DIR}"
CONTAINER_ID="$(docker create "${IMAGE_NAME}")"
trap 'docker rm -f "${CONTAINER_ID}" >/dev/null 2>&1 || true' EXIT
docker cp "${CONTAINER_ID}:/app/android/app/build/outputs/apk/debug/app-debug.apk" "${OUTPUT_APK}"
docker rm -f "${CONTAINER_ID}" >/dev/null 2>&1 || true
trap - EXIT

APK_SIZE="$(du -h "${OUTPUT_APK}" | cut -f1)"

echo ""
echo "=========================================================================="
echo "  APK gerado com sucesso!"
echo "  Arquivo: ${OUTPUT_APK} (${APK_SIZE})"
echo "  API configurada: ${API_URL}"
echo ""
echo "  Proximos passos para testar no celular real:"
echo "    1. Garanta que o backend esta rodando: docker compose up -d"
echo "    2. Conecte o celular na mesma rede Wi-Fi desta maquina."
echo "    3. Verifique se a porta ${APP_PORT} esta liberada no firewall local."
echo "    4. Transfira ${OUTPUT_APK} para o celular e instale o APK"
echo "       (habilitando 'Instalar apps desconhecidos' se solicitado)."
echo "    5. Faca login com user@test.com / qwerasdf."
echo "=========================================================================="
