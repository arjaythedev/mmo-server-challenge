# Surge Arena (P3 MMO)

A native MMO server written in Pascal using the [`p3`](https://github.com/MrLuis/p3) LLVM-backed Pascal compiler, implementing the frozen v1 core contract (`docs/CORE.md`, `docs/PROTOCOL.md`) plus **Surge Arena** gameplay extensions (`0xA1–0xA5`).

## Game Overview
* **Surge & Charges:** `USE` (`Space` / `T`) rolls core outcomes, awards Surge Score, and builds up to 5 **Charges** while upgrading your aura tier (`flags` bits `0–2`).
* **Shockwave (`Q` / Left-Click):** Spend 1 Charge to fire an 80-unit shockwave (`0xA2`), tagging nearby players/bots for bonus Surge Score and broadcasting a visible pulse ring.
* **Proximity Chat (`Enter`):** Chat (`0xA1`) with players within 150 units, rendered as floating bubbles and in the chat log.
* **Live Top-5 Leaderboard (`0xA5`):** Broadcast every 2 seconds.

## Stack & Optimizations
* **Language:** Object Pascal (`--mode=objfpc -O3`) compiled to native machine code via `p3` + LLVM.
* **UDP Transport:** 16 dedicated per-port IO threads (`poll` + `recvfrom` / Linux `recvmmsg`), stateless cookie handshake, and `sendmmsg` batching on Linux.
* **Socket buffers:** 32 MB send / 16 MB receive per port. `setup.sh` (run as root after `ops/tune-linux.sh`, sysctl only) raises `net.core.wmem_max` / `rmem_max` to 64 MB so the kernel grants them; the startup line logs the sizes actually granted.
* **Parallel Fan-Out:** Multi-worker visibility & datagram packing across CPU cores over a 50×50-unit intrusive spatial grid (`200×200` cells) with stamp-based `O(1)` visibility tracking.
