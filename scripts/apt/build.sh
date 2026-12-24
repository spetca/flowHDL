#!/usr/bin/env bash
# Build into a fresh directory. Keep the signing key on the host.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
package=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
fingerprint=$2
[[ $fingerprint =~ ^[A-F0-9]{40}$ ]] || { echo 'Use the full primary GPG fingerprint.' >&2; exit 1; }
mkdir "$3"
out=$(cd "$3" && pwd)
if command -v apt-ftparchive >/dev/null && command -v dpkg-deb >/dev/null; then
    bash "$here/index.sh" "$package" "$out"
else
    # Mount only the package and the empty index directory.
    docker run --rm --platform linux/amd64 -i -v "$package:/input/${package##*/}:ro" -v "$out:/output" \
        ubuntu:24.04 bash -ec '
            apt-get update -qq
            DEBIAN_FRONTEND=noninteractive apt-get install -qqy --no-install-recommends apt-utils >/dev/null
            bash -s -- /input/*.deb /output
        ' < "$here/index.sh"
fi
suite=$out/dists/stable
gpg --batch --export-options export-minimal --export "$fingerprint" > "$out/flowhdl.gpg"
test -s "$out/flowhdl.gpg"
# APT 2.4 and later can scope an embedded key to this source.
cat > "$out/flowhdl.sources" <<'SOURCE'
Types: deb
URIs: https://apt.flowhdl.org
Suites: stable
Components: main
Architectures: amd64
Signed-By:
SOURCE
gpg --batch --armor --export-options export-minimal --export "$fingerprint" |
    sed -e 's/^$/./' -e 's/^/ /' >> "$out/flowhdl.sources"
gpg --local-user "$fingerprint" --digest-algo SHA256 --clearsign -o "$suite/InRelease" "$suite/Release"
gpg --local-user "$fingerprint" --digest-algo SHA256 --armor --detach-sign -o "$suite/Release.gpg" "$suite/Release"
gpgv --keyring "$out/flowhdl.gpg" "$suite/InRelease"
gpgv --keyring "$out/flowhdl.gpg" "$suite/Release.gpg" "$suite/Release"
# Keep the version in the redirect so older signed indexes still fetch their exact package.
echo '/pool/* https://github.com/spetca/flowHDL/releases/download/:splat 302' > "$out/_redirects"
printf '/*\n  Cache-Control: no-cache\n  X-Content-Type-Options: nosniff\n' > "$out/_headers"
