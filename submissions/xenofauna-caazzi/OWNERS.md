# File ownership for parallel work

The orchestrator owns the shared files and the frozen contract. Implementation
agents may only edit their own globs. If a change is needed outside your glob,
ask the orchestrator.

## Shared and frozen files, orchestrator only

```
go.mod
go.sum
vendor/**
Makefile
CONTRACT.md
EXTENSIONS.md
OWNERS.md
data/core.json
install.sh
build.sh
run.sh
setup.sh
README.md
PROGRESS.md
.gitignore
internal/proto/**
internal/sim/core.go
internal/sim/core_test.go
web/proto.js
web/proto.test.js
```

`internal/proto/**` and the core math are frozen with golden vectors. A change
requires a version bump and updated vectors in both Go and JavaScript.

## Workstream globs

| Workstream | Owns | Does not edit |
|---|---|---|
| Net | `internal/net/**` | `internal/proto/**`, `internal/sim/**`, `web/**` |
| Observability | `internal/obs/**` | game, transport sandbox code, `web/**` |
| Sim | `internal/sim/**` except the frozen core files | `internal/proto/**`, `internal/net/**`, `web/**` |
| Game | `internal/game/**` | `internal/proto/**`, `internal/net/**`, `internal/sim/**`, `web/**` |
| Client | `web/index.html`, `web/app.js`, `web/style.css` | all Go code, `web/proto.js` |
| QA | `scripts/**`, `tests/**` | production code |
| Release | packaging scripts, `README.md` | production code |

## Ports and seeds

| Worktree | Port | Seed |
|---|---|---|
| Net | 7100 | 42 |
| Sim | 7200 | 43 |
| Game | 7300 | 44 |
| Client | 7400 | 45 |
| QA | 7500 | 46 |
| Integration | 7000 | 42 |

Each worktree uses its own branch and its own port range. Never run two
worktrees on the same ports.
