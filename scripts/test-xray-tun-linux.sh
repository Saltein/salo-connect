#!/bin/sh
set -eu
: "${XRAY_BIN:?Set XRAY_BIN to the absolute path of Xray 26.11.9}"
npm run build:desktop
SALO_PARENT_NETNS=$(readlink /proc/self/ns/net)
export SALO_PARENT_NETNS
exec unshare --user --map-root-user --net env SALO_XRAY_NETNS=1 node --test .compiled/tests/xray.integration.cjs
