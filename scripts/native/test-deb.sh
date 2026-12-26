#!/bin/sh
# Run inside the stock Ubuntu 24.04 container. The runner tests the desktop separately.
set -eu
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -qq --no-install-recommends -y /installers/*.deb
cd /opt/FlowHDL
test "$(readlink -f /usr/bin/flowhdl)" = "$PWD/flowhdl"
test "$(stat -c %u chrome-sandbox)" = 0
libraries=$(runuser -u ubuntu -- ldd ./flowhdl)
if printf '%s\n' "$libraries" | grep 'not found'; then
    echo 'The Debian package is missing a required library.' >&2
    exit 1
fi
runuser -u ubuntu -- ./resources/runtime/python/bin/python3 -I -B -c \
    'import amaranth, amaranth_yosys, cocotb, flask, numpy, scipy'
runuser -u ubuntu -- flow --version
runuser -u ubuntu -- flow new /tmp/empty.flow
runuser -u ubuntu -- flow add /tmp/empty.flow gain
echo 'FlowHDL runtime dependencies loaded on minimal Ubuntu.'
