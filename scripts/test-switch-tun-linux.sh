#!/bin/sh
set -eu
SALO_TEST_PARENT_NETNS=$(readlink /proc/self/ns/net)
export SALO_TEST_PARENT_NETNS
exec unshare --user --map-root-user --net sh -eu -c '
  ip link set lo up
  ip link add salo-test-link type dummy
  ip link set salo-test-link up
  ip addr add 198.18.0.1/24 dev salo-test-link
  ip -6 addr add 2001:db8:1::1/64 dev salo-test-link nodad
  ip route add default dev salo-test-link
  ip -6 route add default dev salo-test-link
  nft -f - <<RULES
add table inet salo_test_observer
add chain inet salo_test_observer output { type filter hook output priority 300; }
add rule inet salo_test_observer output udp dport 19099 counter
RULES
  # sing-box detects resolvectl via PATH. Keep its DNS setup within this
  # namespace and avoid using the hosts systemd-resolved D-Bus socket.
  SALO_TEST_BINARY=$(realpath "$(command -v "${SING_BOX_BIN:-sing-box}")")
  test -x "$SALO_TEST_BINARY"
  export SALO_TEST_BINARY
  temp=$(mktemp -d)
  cleanup() { rm -rf -- "$temp"; }
  trap cleanup EXIT
  cat > "$temp/sing-box" <<CORE
#!/bin/sh
PATH=/dev/null
export PATH
exec "\$SALO_TEST_BINARY" "\$@"
CORE
  chmod 700 "$temp/sing-box"
  export SING_BOX_BIN="$temp/sing-box"
  export SALO_NATIVE_TUN=1
  node --test .compiled/tests/switch-core.integration.cjs
'
