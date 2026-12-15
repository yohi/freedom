#!/bin/sh
# Isolated runner for the Freedom integration harness (spec 11). Derived from the throwaway PoC.
#
# Every process runs under `env -i` with PATH=/usr/bin:/bin, a per-run HOME, per-run XDG_* directories and
# TMPDIR under one `mktemp -d` root, MOCK_API_KEY=dummy-not-a-secret and OPENCODE_DISABLE_AUTOUPDATE=1.
# Processes are stopped by pidfile only (never `pkill -f`). A pid is signalled only while its environment
# still carries this run's HOME, so a recycled pid is never touched.
#
# Usage:
#   runner.sh init                          -> prints a new run root
#   runner.sh exec ROOT CMD [ARG...]        -> runs CMD isolated, cwd ROOT/repo (use for `--version` too)
#   runner.sh start-mock ROOT PYTHON PORT [DELAY]
#   runner.sh start-web ROOT PYTHON PORT    -> loopback HTTPS Mock + CONNECT proxy (research.fetch acceptance only)
#   runner.sh start-server ROOT BIN PORT    -> password read from ROOT/server.password; optional ROOT/server.env
#   runner.sh stop ROOT                     -> stops this run's processes by pid; fails (keeping the pidfiles) when
#                                              one of them is still alive afterwards
set -eu

die() { echo "runner: $*" >&2; exit 2; }

isolated_env() {
  # $1 = root; prints nothing. Remaining args are executed under env -i.
  r=$1
  shift
  exec env -i \
    PATH=/usr/bin:/bin \
    HOME="$r/home" \
    XDG_CONFIG_HOME="$r/xdg/config" \
    XDG_DATA_HOME="$r/xdg/data" \
    XDG_CACHE_HOME="$r/xdg/cache" \
    XDG_STATE_HOME="$r/xdg/state" \
    XDG_RUNTIME_DIR="$r/xdg/runtime" \
    TMPDIR="$r/tmp" \
    TERM=dumb \
    LANG=C.UTF-8 \
    MOCK_API_KEY=dummy-not-a-secret \
    OPENCODE_DISABLE_AUTOUPDATE=1 \
    "$@"
}

check_root() {
  [ -n "${1:-}" ] || die "missing ROOT"
  [ -f "$1/.freedom-run" ] || die "not a run root: $1"
}

# True when pid $2 is alive and its environment carries HOME=$1/home.
owned() {
  [ -r "/proc/$2/environ" ] || return 1
  { tr '\0' '\n' < "/proc/$2/environ"; } 2>/dev/null | grep -qxF "HOME=$1/home"
}

# Waits (up to 5 s) until owned() holds for a pid just started in the background. Between fork and exec the child
# still has the caller's environment, and `stop` would not recognise it. Fails when the process is gone or never
# became ours.
await_owned() {
  i=0
  while [ $i -lt 50 ]; do
    owned "$1" "$2" && return 0
    kill -0 "$2" 2>/dev/null || return 1
    sleep 0.1
    i=$((i + 1))
  done
  owned "$1" "$2"
}

# Succeeds when the process is gone (or was never ours); fails, printing nothing to stdout, when it survived KILL.
stop_pid() {
  root=$1
  pid=$2
  owned "$root" "$pid" || return 0
  kill -TERM "$pid" 2>/dev/null || true
  i=0
  while [ $i -lt 50 ] && owned "$root" "$pid"; do
    sleep 0.1
    i=$((i + 1))
  done
  if owned "$root" "$pid"; then
    kill -KILL "$pid" 2>/dev/null || true
    i=0
    while [ $i -lt 50 ] && owned "$root" "$pid"; do
      sleep 0.1
      i=$((i + 1))
    done
  fi
  if owned "$root" "$pid"; then
    echo "runner: pid $pid is still running after KILL" >&2
    return 1
  fi
  echo "stopped pid $pid"
}

cmd=${1:-}
[ $# -gt 0 ] && shift

case "$cmd" in
  init)
    base="${TMPDIR:-/tmp}"
    while [ "$base" != "/" ] && [ "${base%/}" != "$base" ]; do base=${base%/}; done
    if [ "$base" = "/" ]; then
      template="/freedom-run.XXXXXX"
    else
      template="$base/freedom-run.XXXXXX"
    fi
    root=$(mktemp -d "$template")
    mkdir -p "$root/home" "$root/xdg/config/opencode" "$root/xdg/data" "$root/xdg/cache" \
      "$root/xdg/state" "$root/xdg/runtime" "$root/tmp" "$root/repo" "$root/plugin"
    chmod 0700 "$root/xdg/runtime"
    : > "$root/.freedom-run"
    (
      cd "$root/repo"
      isolated_env "$root" /bin/sh -c '
        git init -q -b main . &&
        printf "freedom integration fixture repo\n" > README.md &&
        git add README.md &&
        git -c user.name=freedom-test -c user.email=freedom-test@invalid.example commit -q -m init
      '
    )
    echo "$root"
    ;;

  exec)
    root=${1:-}
    check_root "$root"
    shift
    [ $# -gt 0 ] || die "missing command"
    cd "$root/repo"
    isolated_env "$root" "$@"
    ;;

  start-mock)
    root=${1:-}
    check_root "$root"
    python=${2:-}
    port=${3:-}
    delay=${4:-0}
    [ -n "$python" ] && [ -n "$port" ] || die "usage: start-mock ROOT PYTHON PORT [DELAY]"
    here=$(cd "$(dirname "$0")" && pwd)
    mkdir -p "$root/mock-requests"
    (
      cd "$root/tmp"
      isolated_env "$root" "$python" -I "$here/mock_llm.py" --port "$port" --log-dir "$root/mock-requests" \
        --delay "$delay"
    ) < /dev/null > "$root/mock.log" 2>&1 &
    pid=$!
    echo "$pid" > "$root/mock.pid"
    await_owned "$root" "$pid" || die "mock LLM (pid $pid) did not start; see $root/mock.log"
    ;;

  start-web)
    root=${1:-}
    check_root "$root"
    python=${2:-}
    port=${3:-}
    [ -n "$python" ] && [ -n "$port" ] || die "usage: start-web ROOT PYTHON PORT"
    [ -f "$root/certs/server.crt" ] && [ -f "$root/certs/server.key" ] || die "missing $root/certs (server.crt, server.key)"
    here=$(cd "$(dirname "$0")" && pwd)
    mkdir -p "$root/mock-web"
    (
      cd "$root/tmp"
      isolated_env "$root" "$python" -I "$here/mock_web.py" --port "$port" --log-dir "$root/mock-web" \
        --cert-dir "$root/certs"
    ) < /dev/null > "$root/web.log" 2>&1 &
    pid=$!
    echo "$pid" > "$root/web.pid"
    await_owned "$root" "$pid" || die "web mock (pid $pid) did not start; see $root/web.log"
    ;;

  start-server)
    root=${1:-}
    check_root "$root"
    bin=${2:-}
    port=${3:-}
    [ -n "$bin" ] && [ -n "$port" ] || die "usage: start-server ROOT BIN PORT"
    [ -f "$root/server.password" ] || die "missing $root/server.password"
    password=$(cat "$root/server.password")
    # Optional ROOT/server.env (research.fetch acceptance): HTTPS_PROXY (loopback only), NO_PROXY,
    # NODE_EXTRA_CA_CERTS (this root's throw-away CA), and optional test-only FREEDOM_ACCEPTANCE_TRACE
    # (this root's paired-observation sidecar).
    # Parsed line by line and never sourced or evaluated.
    proxy_v=""
    noproxy_v=""
    ca_v=""
    trace_v=""
    if [ -f "$root/server.env" ]; then
      while IFS= read -r line || [ -n "$line" ]; do
        key=${line%%=*}
        val=${line#*=}
        case "$key" in
          HTTPS_PROXY)
            [ -z "$proxy_v" ] || die "duplicate HTTPS_PROXY in server.env"
            # The HTTP proxy is intentionally loopback-only; it tunnels HTTPS origins via CONNECT.
            printf '%s\n' "$val" | grep -Eq '^http://127\.0\.0\.1:[0-9]+$' || die "invalid HTTPS_PROXY in server.env" # NOSONAR
            proxy_v=$val
            ;;
          NO_PROXY)
            [ -z "$noproxy_v" ] || die "duplicate NO_PROXY in server.env"
            printf '%s\n' "$val" | grep -Eq '^[A-Za-z0-9.,:_-]+$' || die "invalid NO_PROXY in server.env"
            noproxy_v=$val
            ;;
          NODE_EXTRA_CA_CERTS)
            [ -z "$ca_v" ] || die "duplicate NODE_EXTRA_CA_CERTS in server.env"
            [ "$val" = "$root/certs/ca.crt" ] || die "invalid NODE_EXTRA_CA_CERTS in server.env"
            ca_v=$val
            ;;
          FREEDOM_ACCEPTANCE_TRACE)
            [ -z "$trace_v" ] || die "duplicate FREEDOM_ACCEPTANCE_TRACE in server.env"
            [ "$val" = "$root/rf-observations.jsonl" ] || die "invalid FREEDOM_ACCEPTANCE_TRACE in server.env"
            trace_v=$val
            ;;
          *) die "unsupported key in server.env" ;;
        esac
      done < "$root/server.env"
      [ -n "$proxy_v" ] && [ -n "$noproxy_v" ] && [ -n "$ca_v" ] || die "server.env must set HTTPS_PROXY, NO_PROXY and NODE_EXTRA_CA_CERTS"
    fi
    (
      cd "$root/repo"
      set -- "$bin" serve --hostname 127.0.0.1 --port "$port" --print-logs --log-level info
      if [ -n "$proxy_v" ]; then
        set -- HTTPS_PROXY="$proxy_v" NO_PROXY="$noproxy_v" NODE_EXTRA_CA_CERTS="$ca_v" "$@"
      fi
      if [ -n "$trace_v" ]; then
        set -- FREEDOM_ACCEPTANCE_TRACE="$trace_v" "$@"
      fi
      isolated_env "$root" OPENCODE_PASSWORD="$password" "$@"
    ) < /dev/null > "$root/server.log" 2>&1 &
    pid=$!
    echo "$pid" > "$root/server.pid"
    await_owned "$root" "$pid" || die "host server (pid $pid) did not start; see $root/server.log"
    ;;

  stop)
    root=${1:-}
    check_root "$root"
    failed=0
    for name in server mock web; do
      f="$root/$name.pid"
      if [ -f "$f" ]; then
        # The pidfile is the only handle on a survivor: remove it only once the process is confirmed gone.
        if stop_pid "$root" "$(cat "$f")"; then
          rm -f "$f"
        else
          failed=1
        fi
      fi
    done
    # Helpers the host spawned for this run (e.g. a pty daemon) carry the same isolated HOME. Stop them by pid.
    for d in /proc/[0-9]*; do
      pid=${d#/proc/}
      [ "$pid" = "$$" ] && continue
      if owned "$root" "$pid"; then
        stop_pid "$root" "$pid" || failed=1
      fi
    done
    [ "$failed" -eq 0 ] || die "could not stop every process of $root"
    ;;

  *)
    die "unknown command: ${cmd:-<none>}"
    ;;
esac
