# Self-contained PGO training client

Vendored from the repository's MIT-licensed ordinary tide-bot at
commit 0364b7f1cac98607057c8b92898de221ca15bb3b, files crates/bot/src/{main,metrics,nav,shard}.rs.
Only the upstream nav test module (which depends on Tidepool-specific
terrain fixtures outside this entry) is omitted. The executable is named
tide-pgo-client and is built only as a local training client. The normal
client and server protocols, movement, RNG, validation, referee reports
and terrain-aware navigation are unchanged. It is not the official scoring
load generator and its build-time report is never a competition score.
The official root bot and infrastructure are untouched.
