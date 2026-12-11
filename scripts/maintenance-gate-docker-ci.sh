#!/usr/bin/env bash
set -euo pipefail
umask 077
export LC_ALL=C

cd "$(git rev-parse --show-toplevel)"
for executable in docker git diff openssl sha256sum tar timeout; do
  command -v "$executable" >/dev/null
done
docker_call() { timeout --foreground --kill-after=5s "$1" docker "${@:2}"; }
d() { docker_call 20s "$@"; }
d info --format '{{.OSType}}' | grep -Fxq linux

pg_image='postgres:17.11-alpine3.23@sha256:9ae4e8f8d0284836a505f0b2e825144e32e20499856e7dc5f7b99e19d10eedd6'
approved_digest='24f70e0fb0514e58774ec33a5161d60ac2f834435678d648d21a030d039ebbb8'
revision="$(git rev-parse HEAD)"
temp_parent="$(cd -- "${RUNNER_TEMP:-${TMPDIR:-/tmp}}" && pwd -P)"
scratch="$(mktemp -d "$temp_parent/ekavio-maintenance-docker-XXXXXXXX")"
owner="$(basename "$scratch" | tr '[:upper:]' '[:lower:]')"
label="org.ekavio.maintenance-acceptance=$owner"
network="$owner"
volume="$owner-pgdata"
image="$owner:production"
postgres="$owner-pg"
probe="$owner-probe"
app="$owner-app"
phase='setup'

owned() {
  if [[ "$1" == container ]]; then
    d container ls --all --quiet --filter "label=$label"
  elif [[ "$1" == image ]]; then
    d image ls --quiet --filter "label=$label" --filter "reference=$image"
  else
    d "$1" ls --quiet --filter "label=$label"
  fi
}

cleanup() {
  local result=$? kind resources resource
  trap - EXIT
  if ((result)); then printf 'Docker acceptance failed during %s\n' "$phase" >&2; fi
  for kind in container network volume image; do
    if ! resources="$(owned "$kind")"; then result=1; continue; fi
    for resource in $resources; do
      case "$kind" in
        container) d container rm --force --volumes "$resource" >/dev/null || result=1 ;;
        image) d image rm "$image" >/dev/null || result=1 ;;
        *) d "$kind" rm "$resource" >/dev/null || result=1 ;;
      esac
    done
    if ! resources="$(owned "$kind")" || [[ -n "$resources" ]]; then
      printf 'Owned %s cleanup could not be verified\n' "$kind" >&2
      result=1
    fi
  done
  if [[ "$scratch" == "$temp_parent"/ekavio-maintenance-docker-* && -d "$scratch" && ! -L "$scratch" ]]; then
    rm -rf -- "$scratch" || result=1
  else
    result=1
  fi
  ((result)) || echo 'Owned Docker resources and scratch removed'
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

phase='production image build'
mkdir "$scratch/build" "$scratch/canonical" "$scratch/database"
# Build from the exact checked-out Git revision. Private or untracked host files stay outside the context.
git archive --format=tar "$revision:backend" | tar -xf - -C "$scratch/build"
docker_call 360s build --target production --label "$label" --tag "$image" "$scratch/build"
[[ "$(d image inspect --format '{{.Config.User}}' "$image")" == node ]]

phase='network isolation'
d image inspect "$pg_image" >/dev/null
d network create --driver bridge --internal --ipv6=false \
  --opt com.docker.network.bridge.gateway_mode_ipv4=isolated --label "$label" "$network" >/dev/null
[[ "$(d network inspect --format '{{.Internal}} {{.EnableIPv6}} {{index .Options "com.docker.network.bridge.gateway_mode_ipv4"}}' \
  "$network")" == 'true false isolated' ]]
d volume create --label "$label" "$volume" >/dev/null
isolated=(--pull=never --label "$label" --network "$network")

assert_isolated() {
  [[ "$(d container inspect --format '{{len .HostConfig.PortBindings}} {{len .NetworkSettings.Networks}}' "$1")" == '0 1' ]]
  [[ "$(d container inspect --format '{{.HostConfig.NetworkMode}}' "$1")" == "$network" ]]
}

phase='certificate and synthetic fixture setup'
openssl rand -hex 24 > "$scratch/database/password"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj '/CN=EkaVio ephemeral CI CA' \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign' \
  -keyout "$scratch/ca.key" -out "$scratch/ca.crt" >/dev/null 2>&1
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=postgres' \
  -keyout "$scratch/database/server.key" -out "$scratch/server.csr" >/dev/null 2>&1
printf '%s\n' 'basicConstraints=critical,CA:FALSE' 'extendedKeyUsage=serverAuth' 'subjectAltName=DNS:postgres' > "$scratch/leaf.ext"
openssl x509 -req -in "$scratch/server.csr" -CA "$scratch/ca.crt" -CAkey "$scratch/ca.key" \
  -CAcreateserial -days 1 -sha256 -extfile "$scratch/leaf.ext" -out "$scratch/database/server.crt" >/dev/null 2>&1
chmod 444 "$scratch/ca.crt"
printf '%s\n' 'local all all trust' 'hostssl all all 0.0.0.0/0 scram-sha-256' > "$scratch/database/pg_hba.conf"
{
  echo 'HTTP_ALLOWED_ORIGINS=https://app.example.invalid'
  echo 'SOCKET_ALLOWED_ORIGINS=https://app.example.invalid'
  echo 'TRUST_PROXY_HOPS=0'
  echo 'EMAIL_TRANSPORT=disabled'
  printf 'JWT_SECRET=%s\n' "$(openssl rand -hex 32)"
  printf 'REFRESH_TOKEN_SECRET=%s\n' "$(openssl rand -hex 32)"
  printf 'DATABASE_URL=postgresql://ekavio_docker_fixture:%s@postgres:5432/ekavio_docker_fixture?sslmode=verify-full&sslrootcert=/tmp/maintenance-ca.crt\n' \
    "$(<"$scratch/database/password")"
} > "$scratch/normal.env"
ca_mount="type=bind,source=$scratch/ca.crt,target=/tmp/maintenance-ca.crt,readonly"
d create "${isolated[@]}" --name "$postgres" --network-alias postgres --network-alias postgres-wrong-name \
  --mount "type=volume,source=$volume,target=/var/lib/postgresql/data" \
  --mount "type=bind,source=$scratch/database,target=/fixtures,readonly" \
  --env POSTGRES_DB=ekavio_docker_fixture --env POSTGRES_USER=ekavio_docker_fixture \
  --env POSTGRES_PASSWORD_FILE=/run/maintenance-tls/password \
  --entrypoint sh "$pg_image" -ec '
    mkdir -p /run/maintenance-tls
    cp /fixtures/* /run/maintenance-tls/
    chown -R postgres:postgres /run/maintenance-tls
    chmod 600 /run/maintenance-tls/server.key /run/maintenance-tls/password
    exec docker-entrypoint.sh postgres -c ssl=on \
      -c ssl_cert_file=/run/maintenance-tls/server.crt -c ssl_key_file=/run/maintenance-tls/server.key \
      -c hba_file=/run/maintenance-tls/pg_hba.conf
  ' >/dev/null
d start "$postgres" >/dev/null
d create "${isolated[@]}" --name "$probe" --no-healthcheck --env-file "$scratch/normal.env" \
  --mount "$ca_mount" "$image" node -e 'setInterval(() => {}, 1000)' >/dev/null
d start "$probe" >/dev/null
assert_isolated "$postgres"
assert_isolated "$probe"
check() {
  docker_call 90s exec -i "$probe" node --input-type=module - "$@" < scripts/maintenance-gate-docker-check.mjs
}
deadline=$((SECONDS + 60))
until d exec "$postgres" pg_isready -q -h 127.0.0.1 -U ekavio_docker_fixture -d ekavio_docker_fixture; do
  ((SECONDS < deadline))
  [[ "$(d container inspect --format '{{.State.Running}}' "$postgres")" == true ]]
  sleep 1
done
check tls

phase='packaged migration verification'
migration_tree="$revision:backend/postgres/migrations"
names="$(git ls-tree --name-only "$migration_tree")"
index=0
while IFS= read -r name; do
  index=$((index + 1))
  [[ "$name" =~ ^[0-9]{3}_[a-z0-9_]+\.sql$ && "${name:0:3}" == "$(printf '%03d' "$index")" ]]
  git cat-file blob "$migration_tree/$name" > "$scratch/canonical/$name"
  checksum="$(sha256sum "$scratch/canonical/$name")"
  printf '%s %s\n' "$name" "${checksum%% *}"
done <<< "$names" > "$scratch/manifest"
[[ "$index" == 24 ]]
read -r digest _ < <(sha256sum "$scratch/manifest")
[[ "$digest" == "$approved_digest" ]]
d cp "$probe:/app/postgres/migrations" "$scratch/packaged"
diff -qr --no-dereference "$scratch/canonical" "$scratch/packaged"
check manifest "$approved_digest"
echo "All 24 packaged migration files match Git and approved inventory $approved_digest"

create_app() {
  d create "${isolated[@]}" --name "$app" --network-alias app \
    --env "EKAVIO_DEPLOYMENT_REVISION=$revision" "$@" "$image" >/dev/null
  [[ "$(d container inspect --format '{{len .HostConfig.PortBindings}} {{.HostConfig.NetworkMode}}' "$app")" == "0 $network" ]]
  d start "$app" >/dev/null
}

expect_healthy() {
  local deadline=$((SECONDS + 65)) state
  while :; do
    state="$(d container inspect --format '{{.State.Running}} {{.State.Health.Status}}' "$app")"
    [[ "$state" == 'true healthy' ]] && break
    [[ "$state" == 'true starting' && "$SECONDS" -lt "$deadline" ]]
    sleep 1
  done
  assert_isolated "$app"
  d exec "$app" node -e '
    const fs = require("node:fs");
    const uid = fs.readFileSync("/proc/1/status", "utf8").match(/^Uid:\s+(\d+)/m);
    if (!uid || Number(uid[1]) === 0 || Number(uid[1]) !== process.getuid()) process.exit(1);
  '
}

stop_app() {
  d stop --time 10 "$app" >/dev/null
  [[ "$(d container inspect --format '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$app")" == 'exited 0 false' ]]
}

expect_blocked() {
  local logs
  create_app "$@"
  [[ "$(d wait "$app")" == 1 ]]
  [[ "$(d container inspect --format '{{.State.Status}} {{.State.OOMKilled}}' "$app")" == 'exited false' ]]
  logs="$(d logs "$app" 2>&1)"
  [[ "$logs" == 'Server startup failed' ]]
  d container rm "$app" >/dev/null
  printf 'PASS %s\n' "$phase"
}

phase='maintenance health, blocked traffic and restart'
create_app --env EKAVIO_OPERATING_MODE=maintenance
for start in 1 2; do
  if [[ "$start" == 2 ]]; then d start "$app" >/dev/null; fi
  expect_healthy
  check maintenance "$revision"
  stop_app
done
d container rm "$app" >/dev/null
echo 'PASS maintenance health, blocked traffic and restart'

normal_config=(--env-file "$scratch/normal.env" --mount "$ca_mount")
normal=("${normal_config[@]}" --env EKAVIO_OPERATING_MODE=normal)
approved=(--env "EKAVIO_NORMAL_RELEASE=$revision:$approved_digest")

phase='absent migration ledger'
expect_blocked "${normal[@]}" "${approved[@]}"
check ledger 0
for through in 21 22 23; do
  phase="migration ledger through $through"
  check migrate "$through"
  check ledger "$through"
  expect_blocked "${normal[@]}" "${approved[@]}"
  check ledger "$through"
done

phase='mismatched migration checksum'
check migrate 24
check ledger 24
check corrupt
expect_blocked "${normal[@]}" "${approved[@]}"
check ledger corrupt
check recover
check ledger 24

phase='missing operating mode'
expect_blocked "${normal_config[@]}" "${approved[@]}"
phase='invalid operating mode'
expect_blocked "${normal_config[@]}" "${approved[@]}" --env EKAVIO_OPERATING_MODE=invalid

phase='missing release approval'
expect_blocked "${normal[@]}"
phase='stale revision approval'
stale_revision="$(printf '%040d' 0)"
if [[ "$stale_revision" == "$revision" ]]; then stale_revision="$(printf '%040d' 1)"; fi
expect_blocked "${normal[@]}" --env "EKAVIO_NORMAL_RELEASE=$stale_revision:$approved_digest"
phase='stale inventory approval'
expect_blocked "${normal[@]}" --env "EKAVIO_NORMAL_RELEASE=$revision:$(printf '%064d' 0)"

phase='approved normal health, authorization and restart'
create_app "${normal[@]}" "${approved[@]}"
for start in 1 2; do
  if [[ "$start" == 2 ]]; then d start "$app" >/dev/null; fi
  expect_healthy
  check normal
  stop_app
done
[[ "$(d logs "$app" 2>&1 | grep -Fxc 'Server shutdown complete')" == 2 ]]
check ledger 24
echo 'PASS approved normal health, authorization and restart'
