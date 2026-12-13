#!/usr/bin/env bash
set -euo pipefail
umask 077
export LC_ALL=C
source "$(dirname -- "$0")/private-release-runtime.sh"

temp_parent="$(cd -- "${TMPDIR:-/tmp}" && pwd -P)"
temp="$(mktemp -d "$temp_parent/ekavio-prr3-test-XXXXXXXX")"
trap '[[ "$temp" == "$temp_parent"/ekavio-prr3-test-* && -d "$temp" && ! -L "$temp" ]] && rm -rf -- "$temp"' EXIT

repo="$temp/repo"
source_path="$temp/source"
mkdir "$source_path"
git init -q "$repo"
manifest="$(printf '%s\n' '{"name":"fixture"}' | git -C "$repo" hash-object -w --stdin)"
lock="$(printf '%s\n' '{"lockfileVersion":3}' | git -C "$repo" hash-object -w --stdin)"
backend_tree="$(printf '100644 blob %s\tpackage-lock.json\n100644 blob %s\tpackage.json\n' "$lock" "$manifest" | git -C "$repo" mktree)"
fixture="$(printf '040000 tree %s\tbackend\n' "$backend_tree" | git -C "$repo" mktree)"
git -c core.autocrlf=false -C "$repo" archive "$fixture" backend | tar -x -C "$source_path"
printf 'private synthetic fixture\n' > "$source_path/backend/fixture.env"
secret_mode="$(stat -c %a "$source_path/backend/fixture.env")"
builtin_umask="$(umask)"
trace="$temp/chmod.trace"

[[ "$(stat -c %a "$source_path/backend/package.json")" == 600 ]]
[[ "$(stat -c %a "$source_path/backend/package-lock.json")" == 600 ]]
[[ "$secret_mode" == 600 ]]
chmod() {
  printf '%s\n' "$@" >> "$trace"
  command chmod "$@"
}
normalize_backend_manifests "$source_path" "$repo" "$fixture"
[[ "$(cat "$trace")" == "$(printf '%s\n' 0644 -- "$source_path/backend/package.json" "$source_path/backend/package-lock.json")" ]]
[[ "$(umask)" == "$builtin_umask" && "$(stat -c %a "$source_path/backend/fixture.env")" == "$secret_mode" ]]
[[ "$(cat "$source_path/backend/fixture.env")" == 'private synthetic fixture' ]]
verify_backend_manifest_bytes "$source_path" "$repo" "$fixture"
case "$(uname -s)" in
  MSYS*|MINGW*|CYGWIN*)
    printf 'INFO checked exact chmod call; Linux runtime read check remains pending\n'
    ;;
  *)
    [[ "$(stat -c %a "$source_path/backend/package.json")" == 644 ]]
    [[ "$(stat -c %a "$source_path/backend/package-lock.json")" == 644 ]]
    ;;
esac
printf 'PASS manifest normalization preserves exact bytes and private permissions\n'

printf 'altered\n' > "$source_path/backend/package-lock.json"
: > "$trace"
if normalize_backend_manifests "$source_path" "$repo" "$fixture"; then exit 1; fi
[[ ! -s "$trace" ]]
unset -f chmod
printf 'PASS manifest mutation rejected before permissions change\n'

exercise() {
  local stage_status=$1 cleanup_status=$2 wrong_label=$3 case_dir
  case_dir="$(mktemp -d "$temp/case-XXXXXXXX")"
  scratch_parent="$case_dir"
  scratch="$(mktemp -d "$scratch_parent/ekavio-rehearsal-XXXXXXXX")"
  local resource trace_file output rc expected label_name
  label_name="${scratch##*/}"
  label="org.ekavio.release-rehearsal=${label_name,,}"
  if [[ "$wrong_label" == true ]]; then label='org.ekavio.release-rehearsal=unrelated'; fi
  local state="$case_dir/state"
  mkdir "$state"
  for resource in container volume network image unrelated; do touch "$state/$resource"; done
  trace_file="$case_dir/trace"
  output="$case_dir/output"

  # The subshell installs the real EXIT handler and exercises the actual
  # startup sequence with deterministic failures from the owned tool doubles.
  set +e
  (
    set -euo pipefail
    exec 3>&1
    exec >"$scratch/private.log" 2>&1
    trap 'finish_rehearsal "$?"' EXIT
    release=fixture; app=app; probe=probe; normal=(normal); approval=(approval)
    phase=preflight
    start_app() { :; }
    healthy() { :; }
    check() { :; }
    blocked() { :; }
    run() { printf 'Private test output must stay private\n'; return "$stage_status"; }
    d() {
      if [[ "$1" == stop || "$1" == rm ]]; then return 0; fi
      local kind=$1 op=$2
      shift 2
      printf '%s %s %s\n' "$kind" "$op" "$*" >> "$trace_file"
      case "$kind" in container|volume|network|image) ;; *) return 9 ;; esac
      if [[ "$op" == ls ]]; then
        local filters="--quiet --filter label=$label"
        if [[ "$kind" == container || "$kind" == image ]]; then filters+=' --all'; fi
        [[ "$*" == "$filters" ]] || return 9
        if [[ -f "$state/$kind" ]]; then printf '%s\n' "$kind"; fi
      else
        [[ "$op" == rm && "${*: -1}" == "$kind" ]] || return 9
        if [[ "$kind" == container && "$cleanup_status" != 0 ]]; then return 9; fi
        rm -- "$state/$kind"
      fi
    }
    rehearse_startup_holds
  ) > "$output" 2>&1
  rc=$?
  set -e

  expected="$stage_status"
  if (( expected == 0 && cleanup_status != 0 )); then expected=1; fi
  [[ "$rc" == "$expected" && -f "$state/unrelated" ]]
  if (( stage_status == 0 )); then
    grep -Fxq 'PASS canonical-migration-runner-through-024' "$output"
    grep -Fxq 'PASS restore-and-verify-disposable-ledger' "$output"
    ! grep -q '^FAIL canonical-migration-runner-through-024' "$output"
  else
    grep -Fxq 'PASS reject-normal-with-incomplete-ledger' "$output"
    grep -Fxq "FAIL canonical-migration-runner-through-024 exit=$stage_status" "$output"
    ! grep -Fxq 'PASS exact-completed-ledger' "$output"
  fi
  ! grep -Fq 'Private test output' "$output"
  if (( cleanup_status == 0 )); then
    grep -Fxq 'PASS owned resource cleanup' "$output"
    for resource in container volume network image; do [[ ! -e "$state/$resource" ]]; done
  else
    grep -Fxq 'FAIL owned resource cleanup exit=1' "$output"
    ! grep -Fxq 'PASS owned resource cleanup' "$output"
  fi
  if [[ "$wrong_label" == true ]]; then
    [[ ! -e "$trace_file" && -d "$scratch" && -f "$state/container" ]]
  else
    [[ ! -e "$scratch" && -s "$trace_file" ]]
  fi
}

exercise 0 0 false
printf 'PASS successful startup stages and verified owned cleanup\n'
exercise 243 0 false
printf 'PASS failed migration reports its stage and preserves exit 243 after cleanup\n'
exercise 0 1 false
printf 'PASS cleanup failure fails an otherwise successful rehearsal\n'
exercise 243 1 false
printf 'PASS independent cleanup failure retains the original rehearsal failure\n'
exercise 0 1 true
printf 'PASS mismatched ownership refuses Docker and scratch removal\n'
