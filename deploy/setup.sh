#!/usr/bin/env bash
set -euo pipefail

# Single-command Docker installer & updater for Fragside Arena (arena2.fragside.com)
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/EthanNixon-mascot/fragside-arena/main/deploy/setup.sh | bash
#
# Optional environment overrides:
#   DOMAIN=arena2.fragside.com PORT=8082 INSTALL_DIR=/opt/fragside-arena BRANCH=main

REPO_URL="${REPO_URL:-https://github.com/EthanNixon-mascot/fragside-arena.git}"
INSTALL_DIR="${INSTALL_DIR:-/opt/fragside-arena}"
DOMAIN="${DOMAIN:-arena2.fragside.com}"
PORT="${PORT:-8082}"
BRANCH="${BRANCH:-main}"

SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Error: Docker is not installed. Install Docker first: curl -fsSL https://get.docker.com | sh"
  exit 1
fi

DOCKER="docker"
if ! docker info >/dev/null 2>&1; then
  DOCKER="${SUDO} docker"
fi

echo "==> [1/4] Fetching Fragside Arena (${BRANCH}) into ${INSTALL_DIR}..."
if [ -d "${INSTALL_DIR}/.git" ]; then
  git -C "${INSTALL_DIR}" fetch origin "${BRANCH}"
  git -C "${INSTALL_DIR}" reset --hard "origin/${BRANCH}"
else
  ${SUDO} mkdir -p "$(dirname "${INSTALL_DIR}")"
  if [ -n "${SUDO}" ]; then
    ${SUDO} git clone --depth 1 --branch "${BRANCH}" "${REPO_URL}" "${INSTALL_DIR}"
    ${SUDO} chown -R "$(id -u):$(id -g)" "${INSTALL_DIR}"
  else
    git clone --depth 1 --branch "${BRANCH}" "${REPO_URL}" "${INSTALL_DIR}"
  fi
fi

BUILD_ID="$(git -C "${INSTALL_DIR}" rev-parse --short HEAD)"

echo "==> [2/4] Replacing any existing fragside-arena2 container..."
${DOCKER} rm -f fragside-arena2 >/dev/null 2>&1 || true

echo "==> [3/4] Building & starting Fragside Arena (build ${BUILD_ID}) on 127.0.0.1:${PORT} -> :80..."
cd "${INSTALL_DIR}"
PORT="${PORT}" BUILD_ID="${BUILD_ID}" ${DOCKER} compose up -d --build --remove-orphans

echo "==> [4/4] Connecting reverse proxy for ${DOMAIN}..."
if ${DOCKER} network inspect fragside_fragside >/dev/null 2>&1; then
  echo "    Connecting fragside-arena2 to Docker network 'fragside_fragside'..."
  ${DOCKER} network connect fragside_fragside fragside-arena2 2>/dev/null || true
  if ${DOCKER} ps --format '{{.Names}}' | grep -qx 'fragside-caddy'; then
    echo "    Reloading fragside-caddy..."
    ${DOCKER} exec fragside-caddy caddy reload --config /etc/caddy/Caddyfile 2>/dev/null || true
  fi
else
  echo "    Docker network 'fragside_fragside' not detected — point your reverse proxy for ${DOMAIN} to http://127.0.0.1:${PORT}"
fi

for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo ""
echo "============================================================"
echo " FRAGSIDE ARENA is running! (build ${BUILD_ID})"
echo "   Container: fragside-arena2  (http://127.0.0.1:${PORT})"
echo "   Status:    $(curl -fsS "http://127.0.0.1:${PORT}/api/status" 2>/dev/null || echo 'starting...')"
echo "   Domain:    https://${DOMAIN}"
echo "   Update:    Re-run this exact same command anytime!"
echo "============================================================"
