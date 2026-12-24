#!/usr/bin/env bash
# Sign the latest published release locally. A dry run makes no public changes.
set -euo pipefail
if [[ $# -lt 1 || $# -gt 2 || ! $1 =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ || ${2:-} != "" && ${2:-} != --deploy ]]; then
    echo 'Usage: bash scripts/apt/publish.sh vX.Y.Z [--deploy]' >&2
    exit 2
fi
here=$(cd "$(dirname "$0")" && pwd)
repo=spetca/flowHDL
tag=$1
name=FlowHDL-${tag#v}-linux-amd64.deb
pin=${XDG_CONFIG_HOME:-"$HOME/.config"}/flowhdl/apt-fingerprint
fingerprint=${FLOW_APT_FINGERPRINT:-}
if [[ -z $fingerprint && -f $pin ]]; then
    fingerprint=$(cat "$pin")
fi
if [[ ! $fingerprint =~ ^[A-F0-9]{40}$ ]]; then
    echo "Set FLOW_APT_FINGERPRINT or save the full signing key fingerprint in $pin." >&2
    exit 1
fi
if [[ -t 0 ]]; then
    GPG_TTY=$(tty)
    export GPG_TTY
fi
# Only a dedicated archive key may be exported. A personal key can expose names and email addresses.
uid=$(gpg --batch --with-colons --list-secret-keys "$fingerprint" | awk -F: '$1 == "uid" { print $10 }')
[[ $uid == 'FlowHDL Archive Signing' ]] || { echo 'Expected a dedicated FlowHDL Archive Signing key.' >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
gh api "repos/$repo/releases/latest" > release.json
jq -e --arg tag "$tag" '.tag_name == $tag and .draft == false and .prerelease == false' release.json >/dev/null ||
    { echo 'Select the latest published stable release.' >&2; exit 1; }
digest=$(jq -er --arg name "$name" '.assets[] | select(.name == $name) | .digest' release.json)
[[ $digest =~ ^sha256:[a-f0-9]{64}$ ]] || { echo 'Missing GitHub release digest.' >&2; exit 1; }
gh release download "$tag" --repo "$repo" --pattern "$name" --pattern SHA256SUMS
line="${digest#sha256:}  $name"
grep -Fxq "$line" SHA256SUMS || { echo 'Release checksums disagree.' >&2; exit 1; }
printf '%s\n' "$line" | shasum -a 256 --check
bash "$here/build.sh" "$name" "$fingerprint" public
grep -Fxq "SHA256: ${digest#sha256:}" public/dists/stable/main/binary-amd64/Packages
cp "$here/wrangler.jsonc" .
echo "Release $tag signed by $fingerprint"
head -1 public/dists/stable/Release
shasum -a 256 public/flowhdl.sources
if [[ ${2:-} != --deploy ]]; then
    npx --yes wrangler@4.175.0 deploy --dry-run
    echo 'Dry run complete. The public repository is unchanged.'
    exit
fi
npx --yes wrangler@4.175.0 deploy
for path in flowhdl.sources dists/stable/InRelease dists/stable/main/binary-amd64/Packages.gz; do
    curl -fsS --retry 3 "https://apt.flowhdl.org/$path" -o deployed
    cmp "public/$path" deployed
done
echo 'Published and verified https://apt.flowhdl.org/dists/stable/InRelease'
