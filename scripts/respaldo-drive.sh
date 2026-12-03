#!/bin/sh
# Respaldo diario a Google Drive (ver DEPLOY.md, "Respaldo en Google Drive").
# Lo ejecuta cron en el servidor: hace una copia fresca de la base, la sube a la carpeta de Drive
# y borra de esa carpeta las copias de más de N días. El registro queda en ~/respaldo-drive.log y el
# resultado (bien o mal) en respaldos/estado-drive.json, que es lo que muestra el panel "Respaldos" de la app.
set -u
cd "$(dirname "$0")/.."
DESTINO="${DRIVE_DESTINO:-gdrive:}" # la raíz del remoto es la carpeta de respaldos (root_folder_id)
DIAS="${DRIVE_DIAS:-30}"
LOG="${HOME:-/tmp}/respaldo-drive.log"

# escribe el estado dentro del contenedor (la carpeta respaldos/ pertenece a root)
estado() { printf '%s' "$1" | docker compose exec -T respaldo sh -c 'cat > /respaldos/estado-drive.json' >/dev/null 2>&1 || true; }

{
  echo "=== $(date '+%Y-%m-%d %H:%M:%S')"
  docker compose exec -T respaldo node server/backup.js \
    && ULTIMO=$(ls -t respaldos/dulceria-*.db | head -1) \
    && rclone copy "$ULTIMO" "$DESTINO" \
    && rclone delete "$DESTINO" --min-age "${DIAS}d" --include "dulceria-*.db" \
    && rclone lsf "$DESTINO" --include "$(basename "$ULTIMO")" | grep -q . \
    && { echo "OK: $ULTIMO subido a $DESTINO (se conservan $DIAS días)"; estado "{\"ok\":true,\"fecha\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"archivo\":\"$(basename "$ULTIMO")\"}"; exit 0; }
  echo "FALLÓ el respaldo a Drive (revisa los mensajes de arriba)"
  estado "{\"ok\":false,\"fecha\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"error\":\"no se pudo subir; revisa ~/respaldo-drive.log en el servidor\"}"
  exit 1
} >>"$LOG" 2>&1
