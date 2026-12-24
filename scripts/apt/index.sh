#!/usr/bin/env bash
# Index one amd64 release. Only Debian tools need Linux.
set -euo pipefail
export LC_ALL=C
package=$(realpath "$1")
out=$(realpath "$2")
version=$(dpkg-deb -f "$package" Version)
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $(dpkg-deb -f "$package" Package) == flowhdl &&
   $(dpkg-deb -f "$package" Architecture) == amd64 &&
   ${package##*/} == "FlowHDL-$version-linux-amd64.deb" ]] || {
    echo 'Expected the FlowHDL amd64 package with a matching release version.' >&2
    exit 1
}
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cd "$stage"
mkdir -p "pool/v$version"
ln -s "$package" "pool/v$version/"
suite=$out/dists/stable
index=$suite/main/binary-amd64/Packages
mkdir -p "$(dirname "$index")"
apt-ftparchive packages pool > "$index"
grep -Fxq "Filename: pool/v$version/${package##*/}" "$index"
gzip -n -9 -c "$index" > "$index.gz"
# Keep the output outside the tree apt-ftparchive scans.
{
    printf 'Valid-Until: %s\n' "$(date -Ru -d '+90 days')"
    apt-ftparchive \
        -o APT::FTPArchive::Release::Origin=FlowHDL \
        -o APT::FTPArchive::Release::Label=FlowHDL \
        -o APT::FTPArchive::Release::Suite=stable \
        -o APT::FTPArchive::Release::Codename=stable \
        -o APT::FTPArchive::Release::Architectures=amd64 \
        -o APT::FTPArchive::Release::Components=main \
        release "$suite"
} > Release
mv Release "$suite/Release"
