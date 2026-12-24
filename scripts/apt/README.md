# FlowHDL APT repository

The `flowhdl-apt` Worker serves a signed index at `apt.flowhdl.org`. GitHub Releases
hosts the amd64 Debian package. APT checks the package against the signed index.

## Set up signing on the release Mac

Install GnuPG and the GitHub CLI. Install Node.js 24 and start Docker Desktop.
Sign in with `gh auth login` and `npx wrangler@4.175.0 login`. The Cloudflare account
must manage `flowhdl.org`.

If you already have an archive key, skip key creation. For a new key, choose a strong passphrase. The public key
identifies the archive without including a personal email address.

```sh
export GPG_TTY="$(tty)"
gpg --quick-generate-key 'FlowHDL Archive Signing' rsa3072 sign 2y
```

Back up the secret key and its revocation certificate offline. Keep the signing key
out of GitHub and Docker. Save the public fingerprint once on the release Mac.
Replace the placeholder with the full fingerprint in uppercase without spaces.

```sh
gpg --fingerprint '=FlowHDL Archive Signing'
dir="${XDG_CONFIG_HOME:-$HOME/.config}/flowhdl"
mkdir -p "$dir"
printf '%s\n' 'YOUR_FULL_FINGERPRINT' > "$dir/apt-fingerprint"
```

To select a different signing key for one run, set `FLOW_APT_FINGERPRINT`.

## Publish after a stable release

Run these commands from the repository root. Replace the example tag with the
latest published release. The first command runs a local check. Enter the passphrase in the GnuPG prompt.

```sh
bash scripts/apt/publish.sh vX.Y.Z
bash scripts/apt/publish.sh vX.Y.Z --deploy
```

The command checks the package against the GitHub asset digest and SHA256SUMS.
It signs the index locally. The deploy step updates only the APT Worker.
Check the SHA-256 of `flowhdl.sources` against the install command below.
If the source file changes, update the checksum here before publication.
Include the checksum in the GitHub release notes.

**Refresh the index before it expires.** The signature covers a 90-day validity
period. If there is no new release, repeat the deploy command for the current tag.
Extend the signing key before it expires. Existing clients need the updated public key
before the previous one expires.

## Install on Ubuntu 24.04 amd64

Run these commands once. The checksum covers the source file and its public key.
APT uses that key only for this repository.

On a minimal Ubuntu installation, FlowHDL 0.6.0 also needs `libgbm1` and
`libasound2t64`. The install command includes both libraries.

```sh
curl -fsSLo flowhdl.sources https://apt.flowhdl.org/flowhdl.sources &&
echo '0f093995699c77611ccea02b760cdae8789595114146e64826bc486e0f94d4fc  flowhdl.sources' | sha256sum -c - &&
sudo install -m 0644 flowhdl.sources /etc/apt/sources.list.d/flowhdl.sources &&
sudo apt update &&
sudo apt install flowhdl libgbm1 libasound2t64
```

Run `flowhdl` as your usual user. Subsequent versions arrive through `apt upgrade`. To remove the source, delete
`/etc/apt/sources.list.d/flowhdl.sources` and run `sudo apt update`.

## Test the repository

The native release workflow runs `test.sh` in a disposable Ubuntu container.
It checks installation and upgrades with a temporary key. It verifies that APT
rejects a changed index and a changed package. It also compares the indexed
download with the Debian installer from the build.
