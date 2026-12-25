#!/usr/bin/env bash
# Block until a background job ends or a condition holds, instead of sleeping and re-checking.
#   wait_for.sh SECONDS --pid PID       wait for the process to exit
#   wait_for.sh SECONDS COMMAND [ARG…]  wait for the command to succeed
# Exits 0 when done and 124 on timeout. The job keeps running after a timeout.
set -euo pipefail

usage() { sed -n '2,5s/^# *//p' "$0" >&2; exit 2; }
[[ $# -ge 2 && "$1" =~ ^[0-9]+$ ]] || usage
limit=$1; shift
if [[ "$1" == --pid ]]; then
  [[ $# -eq 2 && "$2" =~ ^[0-9]+$ ]] || usage
  pid=$2
  finished() { ! ps -p "$pid" >/dev/null; }
else
  finished() { "$@" >/dev/null 2>&1; }
fi

SECONDS=0
until finished "$@"; do
  if (( SECONDS >= limit )); then
    echo "wait_for: not done after ${limit}s" >&2
    exit 124
  fi
  sleep 1
done
echo "wait_for: done after ${SECONDS}s"
