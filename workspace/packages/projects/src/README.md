# `@local/dsh-projects` Source Architecture

This directory is organized into strict architectural layers (dependencies flow downward; no circular dependencies across domain layers):

| Layer | Directory / Entry | Responsibility |
| --- | --- | --- |
| **Package Export** | `public-types.ts` | Stable `"./types"` package export entry |
| **Layer 0–1 (Shared)** | `shared/` | Cross-end DTOs, pure helpers, atomic metadata file I/O & locks |
| **Layer 2 (Records)** | `records/` | Project/session/carrier/deletion persistence store & v1–v15 codecs |
| **Layer 3 (Sources)** | `sources/` | Native source reading, paging, model-visible projection & project history |
| **Layer 4 (Domains)** | `core/`, `library/`, `memory/`, `memory-bot/`, `communication/`, `continuity/`, `features/` | Domain services, lifecycle, library, shared memory & Memory Bot, cross-session communication, session handoff, and feature modules (`overview`, `schedule`, `settings`, `usage`) |
| **Layer 5 (Harness)** | `harness/`, `prompts/` | Request context assembly, read evidence, role instructions, product tools & generated prompt catalog |
| **Layer 6 (Runtime)** | `runtime/` | Top-level `ProjectsRuntime` composition & feature wiring |
| **Client UI** | `client/` | React product UI (`ProjectsPanel`, `controller`, feature panels & design tokens) |
| **Host & Vendored Boundary** | `stock/` | DSH stock host integration (`index.ts`, `host.ts`, `facade.ts`, `client/index.tsx`) and read-only upstream vendored subtrees (see `stock/README.md`) |

## Protected Modules (Do Not Rewrite)

- `stock/client/compat/` — upstream DSH chat/input/user-text compat layer
- `stock/model/pi/` — upstream pi-ai model adapter
- `stock/model/provider-sdk/` — upstream provider SDK copy
- `features/schedule/power-darwin/` — macOS Objective-C++ native power assertion addon
