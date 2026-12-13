#!/usr/bin/env bash
# Build only tracked inputs from this revision. No host paths, ports, Docker
# socket, environment file, persistent volumes or credentials enter the run.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if (( $# )) || compgen -e | grep '^PUBRUSH_E2E_' >/dev/null; then
  echo "No arguments or PUBRUSH_E2E_* overrides allowed" >&2
  exit 2
fi
# Only a local Docker daemon is eligible. A remote context must never
# receive this repository, even when it happens to be the default.
if [[ -n ${DOCKER_HOST:-} || -n ${BUILDX_BUILDER:-} ]] ||
   [[ $(docker context inspect --format '{{.Endpoints.docker.Host}}') != unix:///* ]]; then
  echo "A local Unix-socket Docker context is required" >&2
  exit 2
fi
dir=docs/web-pilot-001
image="pubrush-c3-$(python3 -c 'import secrets; print(secrets.token_hex(12))')"
git archive HEAD backend/{app,alembic,alembic.ini,requirements.txt} \
  web/{package.json,package-lock.json,next.config.ts,tsconfig.json,postcss.config.mjs,public,src} \
  "$dir"/{Dockerfile.e2e,e2e_api.py,e2e-qualification.py,private-recette-proxy.mjs} |
  docker build -f "$dir/Dockerfile.e2e" -t "$image" -
trap 'docker image rm "$image" >/dev/null' EXIT
docker run --rm --init --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --tmpfs /tmp:rw,nosuid,nodev,mode=1777,size=1g \
  --shm-size=256m --env HOME=/tmp "$image"
