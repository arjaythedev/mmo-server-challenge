# Submissions

**Deadline: December 26, 2026.** One entry per person (you can push updates to your PR until the deadline).

Put your entry in its own folder inside this directory:

```
submissions/<game-name>-<github-username>/
├── install.sh       # installs toolchain/runtime on clean Ubuntu 24.04 (runs as root)
├── build.sh         # builds server (and web client if needed) from source (non-root, 10 min limit)
├── run.sh           # starts server in foreground (non-root) on UDP ports PORT..PORT+15 (default 7000-7015)
├── setup.sh         # optional: extra sysctl tuning only (runs as root after ops/tune-linux.sh)
├── web/index.html   # required: playable browser client (committed or built into web/ by build.sh)
├── terrain.txt      # optional: core terrain map (docs/CORE.md -> Terrain); CI and official runs pass it to tide-bot --terrain
├── README.md        # game overview, how to play, stack, and server optimizations
└── ...              # your source code (no build artifacts or prebuilt binaries)
```

See [`../entry/`](../entry/) for a working reference layout, and [`../README.md`](../README.md#how-to-submit) for the full submission rules. Questions? Open a [GitHub Issue](https://github.com/arjaythedev/mmo-server-challenge/issues).
