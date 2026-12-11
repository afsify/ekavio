#!/usr/bin/env bash
set -euo pipefail
umask 077

# The foundation database remains untouched. Its pinned image is already local.
image='postgres:17.11-alpine3.23@sha256:9ae4e8f8d0284836a505f0b2e825144e32e20499856e7dc5f7b99e19d10eedd6'
temp_parent="$(cd -- "${RUNNER_TEMP:-${TMPDIR:-/tmp}}" && pwd -P)"
scratch="$(mktemp -d "$temp_parent/ekavio-maintenance-ci-XXXXXXXX")"
container=''
cleanup() {
  local result=$?
  trap - EXIT
  if [[ -n "$container" ]]; then
    docker rm -f -v -- "$container" >/dev/null || result=1
  fi
  if [[ "$scratch" == "$temp_parent"/ekavio-maintenance-ci-* && -d "$scratch" && ! -L "$scratch" ]]; then
    rm -rf -- "$scratch" || result=1
  else
    result=1
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

openssl rand -hex 24 > "$scratch/password"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj '/CN=localhost' \
  -addext 'subjectAltName=IP:127.0.0.1' \
  -keyout "$scratch/server.key" -out "$scratch/server.crt" >/dev/null 2>&1
chmod 600 "$scratch/password" "$scratch/server.key"

created="$(docker create --pull=never \
  --name "$(basename "$scratch")" \
  --publish 127.0.0.1::5432 \
  --env POSTGRES_USER=ekavio_maintenance \
  --env POSTGRES_PASSWORD_FILE=/fixtures/password \
  --env POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256 \
  --mount "type=bind,source=$scratch,target=/fixtures,readonly" \
  --entrypoint sh "$image" -ec '
    mkdir -p /run/maintenance-tls
    cp /fixtures/server.crt /fixtures/server.key /run/maintenance-tls/
    chown -R postgres:postgres /run/maintenance-tls
    chmod 600 /run/maintenance-tls/server.key
    exec docker-entrypoint.sh postgres -c ssl=on \
      -c ssl_cert_file=/run/maintenance-tls/server.crt \
      -c ssl_key_file=/run/maintenance-tls/server.key
  ')"
[[ "$created" =~ ^[a-f0-9]{64}$ ]]
container="$created"
docker start "$container" >/dev/null
binding="$(docker port "$container" 5432/tcp)"
[[ "$binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]
port="${BASH_REMATCH[1]}"
[[ "$port" != 5432 ]]

ready=false
for ((attempt = 0; attempt < 40; attempt++)); do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -p 5432 -U ekavio_maintenance; then
    ready=true
    break
  fi
  [[ "$(docker inspect --format '{{.State.Running}}' "$container")" == true ]]
  sleep 1
done
if [[ "$ready" != true ]]; then
  echo 'Disposable TLS PostgreSQL did not become ready' >&2
  exit 1
fi

ca_path="$(node -p 'encodeURIComponent(process.argv[1])' "$scratch/server.crt")"
export POSTGRES_MAINTENANCE_TLS_URL="postgresql://ekavio_maintenance:$(<"$scratch/password")@127.0.0.1:$port/postgres?sslmode=verify-full&sslrootcert=$ca_path"
npm run test:maintenance-gate
