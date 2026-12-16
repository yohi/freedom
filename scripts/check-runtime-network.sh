#!/usr/bin/env bash
set -euo pipefail

host_netns="${FREEDOM_HOST_NETNS:-}"
[[ -n "$host_netns" ]] || {
  printf 'Missing host network namespace identity\n' >&2
  exit 1
}

runtime_netns="$(readlink /proc/self/ns/net)"
[[ "$runtime_netns" != "$host_netns" ]] || {
  printf 'Runtime is using the host network namespace\n' >&2
  exit 1
}

interfaces="$(ip -o link show | awk -F': ' '{print $2}')"
[[ "$interfaces" == "lo" ]] || {
  printf 'Unexpected Runtime network interfaces: %s\n' "$interfaces" >&2
  exit 1
}
ip -o link show lo | grep -q '<[^>]*UP' || {
  printf 'Runtime loopback interface is not up\n' >&2
  exit 1
}
[[ -z "$(ip route show)" ]] || {
  printf 'Unexpected Runtime IPv4 routes\n' >&2
  ip route show >&2
  exit 1
}
[[ -z "$(ip -6 route show)" ]] || {
  printf 'Unexpected Runtime IPv6 routes\n' >&2
  ip -6 route show >&2
  exit 1
}
! ip route get 198.51.100.1 >/dev/null 2>&1 || {
  printf 'Runtime has an external IPv4 route\n' >&2
  exit 1
}

printf 'Network namespace: %s (host: %s)\n' "$runtime_netns" "$host_netns"
printf 'Interfaces: %s\nIPv4 routes: none\nIPv6 routes: none\n' "$interfaces"
