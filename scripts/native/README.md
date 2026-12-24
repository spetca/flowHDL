# Native releases

Run **Native installers** in GitHub Actions to test a branch. Pushes to
`ci/native-*` run it automatically. Download the five installer artifacts
from the workflow run within seven days.

Each runner opens a fresh copy of Flow, runs the frequency translator for
258 clocks and checks the linked Verilog. Ubuntu 22.04 tests the extracted AppImage.
Ubuntu 24.04 installs the Debian package with apt and starts the installed
launcher as the runner user. Each platform checks the renderer sandbox. Windows runs the NSIS installer silently.
Both Mac runners copy the app from the mounted DMG.

## Create a draft

Merge the tested changes into main and wait for Flow checks to pass. From a
clean checkout, tag the commit with the version in `flow-hdl/package.json`.
For version 0.7.3 run these commands once.

```sh
git switch main
git pull --ff-only origin main
git tag v0.7.3
git push origin v0.7.3
```

After all five installer tests pass, open **Releases** on GitHub. Review the
draft and its SHA256SUMS file before choosing **Publish release**. Verify
downloaded copies on clean machines, including first launch from a browser
download. CI does not test Gatekeeper or SmartScreen.

The builds have no verified publisher signature or Apple notarization. They
include Python and cocotb. Install an RTL simulator separately for co-simulation.
These installers omit the optional Surfer waveform viewer.
