# Native releases

Run **Native installers** in GitHub Actions to test a branch. Pushes to
`ci/native-*` run it automatically. Download the five installer artifacts
from the workflow run within seven days.

Each runner starts Flow with a fresh profile. It checks the renderer sandbox.
It runs the frequency translator for 258 clocks and checks the linked Verilog.
It also runs the bundled `flow` command, except from the AppImage.
Windows runs the NSIS installer silently. Both Mac runners copy the app from the mounted DMG.
Before launch, `codesign` checks the bundle signature and the app identifier
`org.flowhdl.desktop`. A direct launch can succeed with a broken signature.

Mac builds use an ad hoc signature when `CSC_NAME` is unset. This seals
the app bundle. Apple does not verify the publisher of these builds.

## Linux installers

Linux builds default to the Debian package. The Ubuntu 24.04 runner installs it
with apt and starts Flow as a regular user. A second install in a minimal
Ubuntu container checks the libraries and bundled Python. To repeat this
check, put one locally built amd64 package in `release/` and run the following
command from the repository root.

```sh
docker run --rm -i --platform linux/amd64 -v "$PWD/release:/installers:ro" ubuntu:24.04 sh -s < scripts/native/test-deb.sh
```

For the AppImage, set `FLOW_LINUX_TARGET=AppImage`. The Ubuntu 22.04 runner
checks the packaged desktop entry and launcher. It opens the AppImage through
FUSE. If the system blocks unprivileged user namespaces, Flow stops before
starting Electron. On Ubuntu, install the Debian package instead.

Run `node --test scripts/native/test-linux.mjs` to check the launcher decisions.
The full desktop test needs a Linux host with FUSE and working user namespaces.

## Create a draft

Merge the tested changes into main and wait for Flow checks to pass. From a
clean checkout, tag the commit with the version in `flow-hdl/package.json`.
For version 0.10.1 run these commands once.

```sh
git switch main
git pull --ff-only origin main
git tag v0.10.1
git push origin v0.10.1
```

After all five installer tests pass, open **Releases** on GitHub. Review the
draft and its SHA256SUMS file before choosing **Publish release**. Verify
downloaded copies on clean machines, including first launch from a browser
download. CI does not test Gatekeeper or SmartScreen.

The builds have no verified publisher signature or Apple notarization. They
include Python and cocotb. Install an RTL simulator separately for co-simulation.
These installers omit the optional Surfer waveform viewer.
