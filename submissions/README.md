# Submissions

Put your entry in its own folder inside this directory:

```
submissions/<game-name>-<github-username>/
├── install.sh   # installs toolchain/runtime on Ubuntu 24.04 (runs as root)
├── build.sh     # builds your server from source (runs as normal user)
├── run.sh       # starts server in foreground on UDP ports PORT..PORT+15 (default 7000-7015)
├── setup.sh     # optional: extra sysctl tuning on top of ops/tune-linux.sh
├── README.md    # game overview, how to play, stack, and server optimizations
├── web/         # playable browser client (or document how to run your client in README.md)
└── ...          # your source code (no build artifacts or prebuilt binaries)
```

See [`../entry/`](../entry/) for a working reference layout, and [`../README.md`](../README.md#how-to-submit) for the full submission rules and deadline (**December 26, 2026**).
