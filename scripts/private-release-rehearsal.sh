#!/usr/bin/env bash
set -euo pipefail
umask 077
export LC_ALL=C

release=2b1b99b75973bd0a060cf2f1a70d9e2352187e10
tree=498ad2e2562a523445814d9348eba85c1337e66d
digest=24f70e0fb0514e58774ec33a5161d60ac2f834435678d648d21a030d039ebbb8
pg_image=postgres:18.7-alpine3.24@sha256:ac1095d3d8f13389d89c7e136adc59e9052b550bb5be1cd5f32348e81502a35a
mail_image=axllent/mailpit:v1.27.8@sha256:6abc8e633df15eaf785cfcf38bae48e66f64beecdc03121e249d0f9ec15f0707
browser_image=mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27
web=https://app.ekavio.test:8443
api=https://api.ekavio.test:8443

# Only these fixed phase names and deliberately selected metadata reach GitHub.
exec 3>&1
phase=preflight
trap 'printf "FAIL %s\n" "$phase" >&3' ERR
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
[[ "${GITHUB_REPOSITORY:-}" == afsify/ekavio && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]]
[[ "$(uname -m)" == x86_64 && -z "${DOCKER_HOST:-}${DOCKER_CONTEXT:-}" ]]
[[ "$(docker context inspect --format '{{.Endpoints.docker.Host}}')" == unix:///var/run/docker.sock ]]
[[ "$(docker info --format '{{.OSType}}')" == linux ]]
jq -e '.repository.full_name == "afsify/ekavio" and .repository.private == false' "$GITHUB_EVENT_PATH" >/dev/null
[[ "$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)" -ge $((3584 * 1024)) ]]
[[ "$(df -Pk "$RUNNER_TEMP" | awk 'END {print $4}')" -ge $((8 * 1024 * 1024)) ]]
application="$(cd -- "$1" && pwd -P)"
harness="$(cd -- "$(dirname -- "$0")/.." && pwd -P)"
[[ "$(git -C "$application" rev-parse HEAD)" == "$release" ]]
[[ "$(git -C "$application" rev-parse 'HEAD^{tree}')" == "$tree" ]]
[[ "${REVIEWED_HARNESS_SHA:-}" =~ ^[a-f0-9]{40}$ && "$GITHUB_SHA" == "$REVIEWED_HARNESS_SHA" ]]
[[ "$(git -C "$harness" rev-parse HEAD)" == "$REVIEWED_HARNESS_SHA" ]]
[[ -z "$(git -C "$application" status --porcelain)" ]]
scratch_parent="$(cd -- "$RUNNER_TEMP" && pwd -P)"
scratch="$(mktemp -d "$scratch_parent/ekavio-rehearsal-XXXXXXXX")"
owner="$(basename "$scratch" | tr '[:upper:]' '[:lower:]')"
label="org.ekavio.release-rehearsal=$owner"
image="$owner:production"
postgres="$owner-pg"
mail="$owner-mail"
client="$owner-browser"
probe="$owner-probe"
app="$owner-app"
stage="$owner-stage"
volume="$owner-data"
network="$owner"
d() { timeout --foreground --kill-after=5s 25s docker "$@"; }
run() { timeout --foreground --kill-after=5s "$1" docker "${@:2}"; }
cleanup() {
  local result=$? kind listing id
  trap - EXIT ERR
  for kind in container volume network image; do
    if ! listing="$(d "$kind" ls --all --quiet --filter "label=$label" 2>/dev/null)"; then
      # Network and volume listing do not accept --all.
      if ! listing="$(d "$kind" ls --quiet --filter "label=$label")"; then result=1; continue; fi
    fi
    for id in $listing; do
      if [[ "$kind" == container ]]; then d container rm -fv "$id" || result=1
      else d "$kind" rm "$id" || result=1; fi
    done
    if [[ "$kind" == container ]]; then
      listing="$(d container ls -aq --filter "label=$label")" || result=1
    else listing="$(d "$kind" ls -q --filter "label=$label")" || result=1; fi
    [[ -z "$listing" ]] || result=1
  done
  if [[ "$scratch" == "$scratch_parent"/ekavio-rehearsal-* && -d "$scratch" && ! -L "$scratch" ]]; then
    rm -rf -- "$scratch" || result=1
  else result=1; fi
  if (( result )); then printf 'FAIL %s or cleanup\n' "$phase" >&3
  else printf 'PASS owned resource cleanup\n' >&3; fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
exec >"$scratch/private.log" 2>&1

phase='build and stage dependencies'
mkdir "$scratch/source" "$scratch/canonical" "$scratch/mount" "$scratch/mount/db" "$scratch/mount/mail"
chmod 755 "$scratch/mount" "$scratch/mount/db" "$scratch/mount/mail"
git -C "$application" archive "$release" backend frontend | tar -x -C "$scratch/source"
for dep in "$pg_image" "$mail_image" "$browser_image"; do run 180s pull --platform linux/amd64 "$dep"; done
run 360s build --target production --label "$label" --label "org.opencontainers.image.revision=$release" --tag "$image" "$scratch/source/backend"
[[ "$(d image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}} {{.Config.User}}' "$image")" == "$release node" ]]
run 210s run --rm --name "$stage" --label "$label" --pull=never --user "$(id -u):$(id -g)" \
  --env HOME=/tmp --env VITE_API_URL="$api/api" --env VITE_SOCKET_URL="$api" \
  --mount "type=bind,source=$scratch/source/frontend,target=/work" --workdir /work "$browser_image" \
  sh -ec 'npm ci --no-audit --no-fund && npm run build'
# Extract only certutil from the version- and hash-pinned Ubuntu package.
mkdir "$scratch/nss"
curl --fail --silent --show-error --max-time 45 \
  --output "$scratch/nss.deb" \
  https://security.ubuntu.com/ubuntu/pool/main/n/nss/libnss3-tools_3.98-1ubuntu0.3_amd64.deb
printf '%s  %s\n' '0bb7919188cb21d3bfba5d45b5aa45848aa61b92ced34ff3f8ecda7b92d788c0' "$scratch/nss.deb" | sha256sum --check --status
dpkg-deb -x "$scratch/nss.deb" "$scratch/nss"
image_id="$(d image inspect --format '{{.Id}}' "$image")"
[[ "$image_id" =~ ^sha256:[a-f0-9]{64}$ ]]
frontend_digest="$(cd "$scratch/source/frontend/dist" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -d' ' -f1)"
[[ "$frontend_digest" =~ ^[a-f0-9]{64}$ ]]
printf 'PASS build release=%s harness=%s image=%s frontend=%s\n' "$release" "$REVIEWED_HARNESS_SHA" "$image_id" "$frontend_digest" >&3

phase='owned network and TLS'
control_network="$owner-control"
for bridge in "$network" "$control_network"; do
  d network create --driver bridge --internal --ipv6=false \
    --opt com.docker.network.bridge.gateway_mode_ipv4=isolated --label "$label" "$bridge"
  [[ "$(d network inspect --format '{{.Driver}} {{.Internal}} {{.EnableIPv6}} {{index .Options "com.docker.network.bridge.gateway_mode_ipv4"}}' "$bridge")" == 'bridge true false isolated' ]]
done
d volume create --label "$label" "$volume"
inside=(--pull=never --label "$label" --network "$network" --dns 127.0.0.1 --security-opt no-new-privileges)
assert_container() {
  local container=$1 expected_network=$2 pid
  [[ "$(d container inspect --format '{{len .HostConfig.PortBindings}} {{len .NetworkSettings.Networks}} {{.HostConfig.NetworkMode}} {{json .HostConfig.Dns}} {{.HostConfig.PublishAllPorts}}' "$container")" == "0 1 $expected_network [\"127.0.0.1\"] false" ]]
  pid="$(d container inspect --format '{{.State.Pid}}' "$container")"
  [[ "$pid" =~ ^[1-9][0-9]*$ ]]
  for family in -4 -6; do
    timeout 6s sudo -n nsenter -t "$pid" -n ip -j "$family" route show table all |
      jq -e 'all(.[]; .dst != "default" and .gateway == null)' >/dev/null
  done
  timeout 6s sudo -n nsenter -t "$pid" -n ip -j -6 addr show scope global |
    jq -e 'all(.[]; (.addr_info | length) == 0)' >/dev/null
  d cp "$container:/etc/resolv.conf" "$scratch/resolv.conf"
  [[ "$(awk '$1=="nameserver" { print $2 }' "$scratch/resolv.conf")" == 127.0.0.11 ]]
}
# A reachable, credential-free service on a second owned bridge is the control.
# Neither bridge is published or has a route to the public internet.
canary="$owner-canary"
witness="$owner-witness"
control=(--pull=never --label "$label" --network "$control_network" --dns 127.0.0.1 --security-opt no-new-privileges --no-healthcheck)
egress_check="$harness/scripts/private-release-egress.mjs"
d run -d "${control[@]}" --name "$canary" \
  --mount "type=bind,source=$egress_check,target=/qa-egress.mjs,readonly" "$image" node /qa-egress.mjs serve
d run -d "${control[@]}" --name "$witness" "$image" node -e 'setInterval(() => {}, 1000)'
assert_container "$canary" "$control_network"
assert_container "$witness" "$control_network"
canary_ip="$(d container inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$canary")"
egress() {
  run 12s exec -i "$1" node --input-type=module - "$2" "$canary_ip" < "$egress_check"
}
deadline=$((SECONDS + 15))
until egress "$witness" witness; do
  ((SECONDS < deadline)); sleep 1
done
printf 'PASS isolated TCP and UDP positive control\n' >&3
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 1 -subj '/CN=EkaVio rehearsal ephemeral CA' \
  -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign' \
  -keyout "$scratch/ca.key" -out "$scratch/mount/ca.crt"
chmod 444 "$scratch/mount/ca.crt"
leaf() {
  local dir=$1 host=$2 san=$3
  openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$host" -keyout "$dir/server.key" -out "$scratch/leaf.csr"
  printf 'basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "$san" > "$scratch/leaf.ext"
  openssl x509 -req -in "$scratch/leaf.csr" -CA "$scratch/mount/ca.crt" -CAkey "$scratch/ca.key" \
    -CAcreateserial -days 1 -sha256 -extfile "$scratch/leaf.ext" -out "$dir/server.crt"
}
mkdir "$scratch/mount/web"
leaf "$scratch/mount/db" postgres DNS:postgres
leaf "$scratch/mount/mail" mail DNS:mail
leaf "$scratch/mount/web" app.ekavio.test DNS:app.ekavio.test,DNS:api.ekavio.test
db_password="$(openssl rand -hex 24)"
smtp_password="$(openssl rand -hex 24)"
login_password="$(openssl rand -hex 24)"
phone=+12025550123
printf '%s\n' "$db_password" > "$scratch/mount/db/password"
printf 'rehearsal:%s\n' "$smtp_password" > "$scratch/mount/mail/auth"
printf '%s\n' 'local all all trust' 'hostssl all all 0.0.0.0/0 scram-sha-256' > "$scratch/mount/db/pg_hba.conf"
{
  echo EKAVIO_DEPLOYMENT_REVISION="$release"
  echo HTTP_ALLOWED_ORIGINS="$web"
  echo SOCKET_ALLOWED_ORIGINS="$web"
  echo APP_PUBLIC_URL="$web"
  echo TRUST_PROXY_HOPS=1
  echo EMAIL_TRANSPORT=smtp
  echo EMAIL_FROM=rehearsal@example.invalid
  echo SMTP_HOST=mail
  echo SMTP_PORT=1025
  echo SMTP_SECURE=false
  echo SMTP_USER=rehearsal
  echo SMTP_PASS="$smtp_password"
  echo NODE_EXTRA_CA_CERTS=/tmp/maintenance-ca.crt
  echo JWT_SECRET="$(openssl rand -hex 32)"
  echo REFRESH_TOKEN_SECRET="$(openssl rand -hex 32)"
  echo "DATABASE_URL=postgresql://ekavio_docker_fixture:$db_password@postgres:5432/ekavio_docker_fixture?sslmode=verify-full&sslrootcert=/tmp/maintenance-ca.crt"
} > "$scratch/app.env"
{
  echo NODE_ENV=staging
  echo STAGING_BOOTSTRAP_CONFIRM=staging
  echo STAGING_BOOTSTRAP_PHONE="$phone"
  echo STAGING_BOOTSTRAP_PASSWORD="$login_password"
  echo STAGING_BOOTSTRAP_USER_NAME=Synthetic Operator
  echo STAGING_BOOTSTRAP_ORGANIZATION_NAME=Synthetic Workspace
  echo STAGING_BOOTSTRAP_ORGANIZATION_TYPE=clinic
  echo STAGING_BOOTSTRAP_BRANCH_TIMEZONE=Asia/Kolkata
} > "$scratch/bootstrap.env"
printf 'QA_PHONE=%s\nQA_PASSWORD=%s\n' "$phone" "$login_password" > "$scratch/client.env"
ca=(--mount "type=bind,source=$scratch/mount/ca.crt,target=/tmp/maintenance-ca.crt,readonly")
normal=(--env-file "$scratch/app.env" "${ca[@]}" --env EKAVIO_OPERATING_MODE=normal)
approval=(--env "EKAVIO_NORMAL_RELEASE=$release:$digest")
d run -d "${inside[@]}" --name "$postgres" --network-alias postgres --network-alias postgres-wrong-name \
  --mount "type=volume,source=$volume,target=/var/lib/postgresql" \
  --mount "type=bind,source=$scratch/mount/db,target=/fixtures,readonly" \
  --env PGDATA=/var/lib/postgresql/fixture --env POSTGRES_DB=ekavio_docker_fixture --env POSTGRES_USER=ekavio_docker_fixture \
  --env POSTGRES_PASSWORD_FILE=/run/fixture/password --entrypoint sh "$pg_image" -ec '
    mkdir -p /run/fixture
    cp /fixtures/* /run/fixture/
    chown -R postgres:postgres /run/fixture
    chmod 600 /run/fixture/server.key /run/fixture/password
    exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/run/fixture/server.crt \
      -c ssl_key_file=/run/fixture/server.key -c hba_file=/run/fixture/pg_hba.conf \
      -c shared_buffers=64MB -c max_connections=20
  '
d run -d "${inside[@]}" --name "$mail" --network-alias mail --user 0:0 \
  --mount "type=bind,source=$scratch/mount/mail,target=/fixture,readonly" \
  --env MP_SMTP_TLS_CERT=/fixture/server.crt --env MP_SMTP_TLS_KEY=/fixture/server.key \
  --env MP_SMTP_REQUIRE_STARTTLS=true --env MP_SMTP_AUTH_FILE=/fixture/auth "$mail_image"
d run -d "${inside[@]}" --name "$probe" --no-healthcheck --env-file "$scratch/app.env" "${ca[@]}" \
  "$image" node -e 'setInterval(() => {}, 1000)'
for c in "$postgres" "$mail" "$probe"; do assert_container "$c" "$network"; done
# Reuse the committed MG-03 probe with its single PostgreSQL version constant
# adapted in scratch. Keep all TLS and ledger assertions intact.
mg="$application/scripts/maintenance-gate-docker-check.mjs"
[[ "$(grep -c "version: '170011'" "$mg")" == 1 ]]
sed "s/version: '170011'/version: '180007'/" "$mg" > "$scratch/mg.mjs"
check() { run 70s exec -i "$probe" node --input-type=module - "$@" < "$scratch/mg.mjs"; }
deadline=$((SECONDS + 65))
until d exec "$postgres" pg_isready -q -h 127.0.0.1 -U ekavio_docker_fixture -d ekavio_docker_fixture; do
  ((SECONDS < deadline)); sleep 1
done
check tls
egress "$probe" deny
printf 'PASS TLS and owned network isolation\n' >&3

phase='packaged canonical migrations'
git -C "$application" ls-tree --name-only "$release:backend/postgres/migrations" > "$scratch/names"
index=0
while IFS= read -r name; do
  index=$((index+1))
  [[ "$name" =~ ^[0-9]{3}_[a-z0-9_]+\.sql$ && "$name" == "$(printf '%03d' "$index")"_* ]]
  git -C "$application" cat-file blob "$release:backend/postgres/migrations/$name" > "$scratch/canonical/$name"
  checksum="$(sha256sum "$scratch/canonical/$name" | cut -d' ' -f1)"
  printf '%s %s\n' "$name" "$checksum"
done < "$scratch/names" > "$scratch/manifest"
[[ "$index" == 24 && "$(sha256sum "$scratch/manifest" | cut -d' ' -f1)" == "$digest" ]]
d cp "$probe:/app/postgres/migrations" "$scratch/packaged"
diff -qr --no-dereference "$scratch/canonical" "$scratch/packaged"
check manifest "$digest"
printf 'PASS canonical migrations 24 %s\n' "$digest" >&3

phase='maintenance and fail-closed startup'
start_app() {
  d run -d "${inside[@]}" --name "$app" --network-alias app "$@" "$image"
}
healthy() {
  local until=$((SECONDS + 70)) state
  until [[ "$(d inspect --format '{{.State.Health.Status}}' "$app")" == healthy ]]; do
    state="$(d inspect --format '{{.State.Running}}' "$app")"
    [[ "$state" == true && "$SECONDS" -lt "$until" ]]; sleep 1
  done
  assert_container "$app" "$network"
}
blocked() {
  start_app "$@"
  [[ "$(d wait "$app")" == 1 ]]
  [[ "$(d logs "$app" 2>&1)" == 'Server startup failed' ]]
  d rm "$app"
}
start_app --env "EKAVIO_DEPLOYMENT_REVISION=$release" --env EKAVIO_OPERATING_MODE=maintenance
healthy
check maintenance "$release"
d stop "$app"; d rm "$app"
check ledger 0
blocked "${normal[@]}" "${approval[@]}"
check migrate 21
check ledger 21
blocked "${normal[@]}" "${approval[@]}"
run 100s exec "$probe" npm run db:migrate
check ledger 24
blocked "${normal[@]}"
blocked "${normal[@]}" --env "EKAVIO_NORMAL_RELEASE=$release:$(printf '%064d' 0)"
check corrupt
blocked "${normal[@]}" "${approval[@]}"
check ledger corrupt
check recover
check ledger 24
printf 'PASS maintenance and fail-closed startup\n' >&3

phase='initial synthetic bootstrap and licensed seat'
run 70s run --rm "${inside[@]}" --env-file "$scratch/app.env" --env-file "$scratch/bootstrap.env" "${ca[@]}" \
  "$image" npm run staging:bootstrap > "$scratch/bootstrap.json"
run 45s exec -i "$probe" node --input-type=module - < "$harness/scripts/private-release-bootstrap-check.mjs"
check ledger 24
printf 'PASS synthetic bootstrap and licensed seat\n' >&3

phase='production HTTPS browser'
start_app "${normal[@]}" "${approval[@]}"
healthy
check normal
egress "$app" deny
d run -d "${inside[@]}" --name "$client" --user "$(id -u):$(id -g)" --env HOME=/tmp/browser-home \
  --env NODE_EXTRA_CA_CERTS=/tmp/maintenance-ca.crt --env-file "$scratch/client.env" \
  --add-host app.ekavio.test:127.0.0.1 --add-host api.ekavio.test:127.0.0.1 "${ca[@]}" \
  --mount "type=bind,source=$scratch/mount/web,target=/qa-tls,readonly" \
  --mount "type=bind,source=$scratch/source/frontend,target=/work,readonly" \
  --mount "type=bind,source=$scratch/nss/usr/bin/certutil,target=/qa-certutil,readonly" \
  --mount "type=bind,source=$harness/scripts/private-release-browser.mjs,target=/qa-browser.mjs,readonly" \
  --mount "type=bind,source=$harness/scripts/private-release-contracts.mjs,target=/private-release-contracts.mjs,readonly" \
  "$browser_image" sleep infinity
assert_container "$client" "$network"
egress "$client" deny
run 450s exec "$client" sh -ec '
  mkdir -p "$HOME/.pki/nssdb" "$HOME/.local/share/pki/nssdb"
  for db in "$HOME/.pki/nssdb" "$HOME/.local/share/pki/nssdb"; do
    /qa-certutil -N --empty-password -d "sql:$db"
    /qa-certutil -A -d "sql:$db" -n rehearsal -t "C,," -i /tmp/maintenance-ca.crt
  done
  exec node /qa-browser.mjs
' > "$scratch/browser.receipt" || {
  grep -E '^FAIL browser [a-zA-Z0-9 .,()-]+$' "$scratch/browser.receipt" >&3 || true
  exit 1
}
grep -E '^PASS browser [a-zA-Z0-9 .,()-]+$' "$scratch/browser.receipt" >&3
grep -Fxq 'PASS browser acceptance' "$scratch/browser.receipt"
egress "$witness" witness
printf 'PASS production HTTPS browser acceptance\n' >&3
phase='cleanup'
