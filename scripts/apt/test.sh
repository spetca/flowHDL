#!/usr/bin/env bash
# Run only in a disposable Ubuntu container. Exercise apt itself with small fixture packages.
set -euo pipefail
[[ -f /.dockerenv && $EUID == 0 ]] || { echo 'Run this test in Docker.' >&2; exit 1; }
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
root=$(mktemp -d)
chmod 755 "$root"
export GNUPGHOME="$root/gnupg"
mkdir -m 700 "$GNUPGHOME"
gpg --batch --pinentry-mode loopback --passphrase '' --quick-gen-key 'FlowHDL APT Test' rsa2048 sign 1d
key=$(gpg --with-colons --list-keys | awk -F: '/^fpr:/{print $10; exit}')
here=$(cd "$(dirname "$0")" && pwd)
cd "$root"
mkdir -p fixture/DEBIAN
repo=$root/public
build() {
    local version=$1 name=FlowHDL-$1-linux-amd64.deb
    cat > fixture/DEBIAN/control <<CONTROL
Package: flowhdl
Version: $version
Architecture: amd64
Maintainer: Test <test@example.invalid>
Description: Local update test
CONTROL
    dpkg-deb --build fixture "$name"
    bash "$here/build.sh" "$name" "$key" "$root/$version"
    mkdir -p "$version/pool/v$version"
    cp "$name" "$version/pool/v$version/"
    ln -sfn "$version" "$repo"
}
# Use one trusted key for both versions. Keep the container's Ubuntu sources out of this test.
apt() {
    apt-get -o Dir::Etc::sourcelist="$root/test.sources" -o Dir::Etc::sourceparts=- \
        -o Acquire::Languages=none -o Acquire::Retries=0 -qq "$@"
}
build 0.0.1
sed "s|https://apt.flowhdl.org|file:$repo|" "$repo/flowhdl.sources" > test.sources
apt update --error-on=any
apt install -y flowhdl
[[ $(dpkg-query -W -f='${Version}' flowhdl) == 0.0.1 ]]
build 0.0.2
release=$repo/dists/stable/InRelease
cp "$release" original
sed -i 's/^Label: FlowHDL/Label: invalid/' "$release"
if apt update --error-on=any > log 2>&1; then
    echo 'APT accepted changed metadata.' >&2; exit 1
fi
grep -Eq 'BADSIG|invalid signature|signatures were invalid' log || { cat log; exit 1; }
cp original "$release"
apt update --error-on=any
package=$repo/pool/v0.0.2/FlowHDL-0.0.2-linux-amd64.deb
printf X | dd of="$package" bs=1 seek=128 conv=notrunc status=none
if apt install --only-upgrade -y flowhdl > log 2>&1; then
    echo 'APT accepted a changed package.' >&2; exit 1
fi
grep -q 'Hash Sum mismatch' log || { cat log; exit 1; }
cp FlowHDL-0.0.2-linux-amd64.deb "$package"
apt install --only-upgrade -y flowhdl
[[ $(dpkg-query -W -f='${Version}' flowhdl) == 0.0.2 ]]
echo 'APT rejected both changes and upgraded the original package.'

# Confirm that the real package built by the release runner has the expected name and digest.
if [[ $# == 1 ]]; then
    version=$(dpkg-deb -f "$1" Version)
    bash "$here/build.sh" "$1" "$key" "$root/actual"
    mkdir -p "actual/pool/v$version"
    ln -s "$(realpath "$1")" "actual/pool/v$version/"
    ln -sfn actual "$repo"
    apt update --error-on=any
    install -d -o _apt downloads
    (cd downloads && apt download "flowhdl=$version")
    cmp "$1" "downloads/flowhdl_${version}_amd64.deb"
    echo 'APT retrieved the exact release package.'
fi
