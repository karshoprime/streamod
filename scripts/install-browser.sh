#!/usr/bin/env bash
# Installs (or updates) the Chromium browser for streamod's "Browser" menu.
# Runs in Docker, listens only on 127.0.0.1:3000, and is opened through streamod.
#   bash scripts/install-browser.sh          install / update and start
#   bash scripts/install-browser.sh stop     stop it (frees RAM/CPU)
#   bash scripts/install-browser.sh start    start it again
#   bash scripts/install-browser.sh remove   remove the container (profile in /opt/streamod-browser is kept)
# Light settings by default (no GPU on the VPS, CPU shared with live streams, and a
# remote screen sent over a long distance): 20 fps, 2.5 Mbps, 1280x720, no audio.
# Override when needed, e.g.:  BROWSER_FPS=30 BROWSER_WIDTH=1600 BROWSER_HEIGHT=900 BROWSER_AUDIO=true bash scripts/install-browser.sh
set -e
NAME=streamod-browser
DATA=/opt/streamod-browser
PORT=${BROWSER_PORT:-3000}
IMAGE=lscr.io/linuxserver/chromium:latest

case "${1:-install}" in
  stop)   docker stop $NAME && echo "Browser stopped."; exit 0 ;;
  start)  docker start $NAME && echo "Browser started."; exit 0 ;;
  remove) docker rm -f $NAME && echo "Browser removed (profile kept in $DATA)."; exit 0 ;;
esac

if [ "$(id -u)" -ne 0 ]; then SUDO=sudo; else SUDO=; fi

if ! command -v docker >/dev/null 2>&1; then
  echo ">> Installing Docker..."
  curl -fsSL https://get.docker.com | $SUDO sh
fi

FREE_MB=$(free -m | awk '/^Mem:/{print $7}')
echo ">> Available RAM: ${FREE_MB} MB (the browser uses about 1-2 GB)"
if [ "${FREE_MB:-0}" -lt 1500 ]; then
  echo "!! Less than 1.5 GB RAM available. Live streams may be affected. Continuing anyway."
fi

$SUDO mkdir -p "$DATA"
echo ">> Pulling $IMAGE ..."
$SUDO docker pull $IMAGE
$SUDO docker rm -f $NAME >/dev/null 2>&1 || true

echo ">> Starting $NAME ..."
$SUDO docker run -d --name $NAME --restart unless-stopped \
  -p 127.0.0.1:${PORT}:3000 \
  -e PUID=1000 -e PGID=1000 \
  -e TZ="$(cat /etc/timezone 2>/dev/null || echo Asia/Kuala_Lumpur)" \
  -e SUBFOLDER=/browser-app/ \
  -e SELKIES_FRAMERATE="${BROWSER_FPS:-20},8-60" \
  -e SELKIES_VIDEO_BITRATE="${BROWSER_BITRATE:-2500},500-8000" \
  -e SELKIES_ENCODER="h264enc,jpeg" \
  -e SELKIES_MANUAL_WIDTH="${BROWSER_WIDTH:-1280}" \
  -e SELKIES_MANUAL_HEIGHT="${BROWSER_HEIGHT:-720}" \
  -e SELKIES_AUDIO_ENABLED="${BROWSER_AUDIO:-false}" \
  -e TITLE="streamod browser" \
  -v "$DATA":/config \
  --shm-size=1gb \
  --security-opt seccomp=unconfined \
  $IMAGE >/dev/null

for i in $(seq 1 30); do
  if curl -s -o /dev/null "http://127.0.0.1:${PORT}/browser-app/"; then
    echo ">> Browser is running. Open streamod -> Browser (admin account)."
    exit 0
  fi
  sleep 2
done
echo "!! The container started but is not answering yet. Check: docker logs $NAME"
