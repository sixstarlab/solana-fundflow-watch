#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 SixStar Lab
#
# Runs the checks for action.yml. Inputs come from the environment, never from the command line text, and the node URL
# goes to the tool on standard input ("--rpc -") so it is not in the process list or the log.
set -u
set -f

if [ -z "${RPC_URL:-}" ]; then
  echo "error: the rpc-url input is empty" >&2
  exit 2
fi

addresses() {
  printf '%s' "$1" | tr ',\n\r\t' '    ' | tr -s ' ' '\n' | sed '/^$/d'
}

valid() {
  local a
  for a in "$@"; do
    if ! printf '%s' "$a" | grep -Eq '^[1-9A-HJ-NP-Za-km-z]{32,44}$'; then
      echo "error: not a Solana address: $a" >&2
      return 1
    fi
  done
}

wait_floor="${WAIT_FLOOR:-0}"
if ! printf '%s' "$wait_floor" | grep -Eq '^[0-9]{1,7}$'; then
  echo "error: wait-floor must be a whole number of seconds" >&2
  exit 2
fi

failed=0
weak=false

mapfile -t ms < <(addresses "${MULTISIGS:-}")
if [ "${#ms[@]}" -gt 0 ]; then
  valid "${ms[@]}" || exit 2
  printf '%s\n' "$RPC_URL" | node "$CLI" check multisig "${ms[@]}" --rpc - --wait-floor "$wait_floor"
  code=$?
  if [ "$code" -eq 1 ]; then
    weak=true
    if [ "${FAIL_ON_WEAK:-true}" = "true" ]; then failed=1; fi
  elif [ "$code" -ne 0 ]; then
    failed=1
  fi
fi

mapfile -t ps < <(addresses "${PROGRAMS:-}")
if [ "${#ps[@]}" -gt 0 ]; then
  valid "${ps[@]}" || exit 2
  printf '%s\n' "$RPC_URL" | node "$CLI" check program "${ps[@]}" --rpc - --fail-on-weak --wait-floor "$wait_floor"
  code=$?
  if [ "$code" -eq 1 ]; then
    weak=true
    if [ "${FAIL_ON_WEAK:-true}" = "true" ]; then failed=1; fi
  elif [ "$code" -ne 0 ]; then
    failed=1
  fi
fi

if [ "${#ms[@]}" -eq 0 ] && [ "${#ps[@]}" -eq 0 ]; then
  echo "error: give at least one address in multisigs or programs" >&2
  exit 2
fi

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "weak=$weak" >> "$GITHUB_OUTPUT"
fi
exit "$failed"
