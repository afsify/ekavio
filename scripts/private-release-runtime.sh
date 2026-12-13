# Runtime helpers sourced by private-release-rehearsal.sh and its local tests.

verify_backend_manifest_bytes() {
  local source=$1 application=$2 release=$3 name file expected actual
  for name in package.json package-lock.json; do
    file="$source/backend/$name"
    [[ -f "$file" && ! -L "$file" ]] || return 1
    expected="$(git -C "$application" rev-parse "$release:backend/$name")" || return
    actual="$(git hash-object --no-filters -- "$file")" || return
    [[ "$actual" == "$expected" ]] || return 1
  done
}

normalize_backend_manifests() {
  verify_backend_manifest_bytes "$@" || return
  chmod 0644 -- "$1/backend/package.json" "$1/backend/package-lock.json" || return
  verify_backend_manifest_bytes "$@"
}

pass_stage() {
  printf 'PASS %s\n' "$phase" >&3
}

rehearse_startup_holds() {
  phase='maintenance-health-and-traffic-rejection'
  start_app --env "EKAVIO_DEPLOYMENT_REVISION=$release" --env EKAVIO_OPERATING_MODE=maintenance
  healthy
  check maintenance "$release"
  d stop "$app"
  d rm "$app"
  pass_stage

  phase='empty-ledger-verification'
  check ledger 0
  pass_stage

  phase='reject-normal-without-migrations'
  blocked "${normal[@]}" "${approval[@]}"
  pass_stage

  phase='migrate-through-021'
  check migrate 21
  check ledger 21
  pass_stage

  phase='reject-normal-with-incomplete-ledger'
  blocked "${normal[@]}" "${approval[@]}"
  pass_stage

  phase='canonical-migration-runner-through-024'
  run 100s exec "$probe" npm run db:migrate
  pass_stage

  phase='exact-completed-ledger'
  check ledger 24
  pass_stage

  phase='reject-missing-release-approval'
  blocked "${normal[@]}"
  pass_stage

  phase='reject-invalid-release-approval'
  blocked "${normal[@]}" --env "EKAVIO_NORMAL_RELEASE=$release:$(printf '%064d' 0)"
  pass_stage

  phase='corrupt-disposable-checksum'
  check corrupt
  pass_stage

  phase='reject-corrupted-checksum'
  blocked "${normal[@]}" "${approval[@]}"
  check ledger corrupt
  pass_stage

  phase='restore-and-verify-disposable-ledger'
  check recover
  check ledger 24
  pass_stage
}

cleanup_owned_resources() {
  local result=0 kind listing id name
  local -a filters
  [[ -n "${scratch:-}" ]] || return 0
  name="${scratch##*/}"
  [[ "$name" =~ ^ekavio-rehearsal-[[:alnum:]]{8}$ &&
     "$scratch" == "${scratch_parent:-}/$name" &&
     -d "$scratch" && ! -L "$scratch" && -O "$scratch" &&
     "$(cd -- "$scratch" && pwd -P)" == "$scratch" &&
     "${label:-}" == "org.ekavio.release-rehearsal=${name,,}" ]] || return 1

  for kind in container volume network image; do
    filters=(--quiet --filter "label=$label")
    if [[ "$kind" == container || "$kind" == image ]]; then filters+=(--all); fi
    if ! listing="$(d "$kind" ls "${filters[@]}")"; then result=1; continue; fi
    while IFS= read -r id; do
      [[ -n "$id" ]] || continue
      if [[ "$kind" == container ]]; then d container rm -fv -- "$id" || result=1
      else d "$kind" rm -- "$id" || result=1; fi
    done <<< "$listing"
    if ! listing="$(d "$kind" ls "${filters[@]}")" || [[ -n "$listing" ]]; then result=1; fi
  done

  if ! rm -rf -- "$scratch" || [[ -e "$scratch" || -L "$scratch" ]]; then result=1; fi
  return "$result"
}

finish_rehearsal() {
  local status=$1
  trap - EXIT
  if (( status != 0 )); then printf 'FAIL %s exit=%d\n' "$phase" "$status" >&3; fi
  if cleanup_owned_resources; then
    printf 'PASS owned resource cleanup\n' >&3
  else
    printf 'FAIL owned resource cleanup exit=1\n' >&3
    if (( status == 0 )); then status=1; fi
  fi
  exit "$status"
}
