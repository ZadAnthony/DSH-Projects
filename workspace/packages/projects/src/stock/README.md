# `src/stock/` — DSH Host Integration & Vendored Boundary

`src/stock/` isolates all DeepSeek Harness (DSH) host-binding code and upstream vendored subtrees from the domain layers under `src/`.

## Load-Bearing Package Entrypoints

- `src/stock/index.ts` → compiled to `lib/index.js` (`package.json` `"."` export)
- `src/stock/types.ts` → compiled to `lib/types/stock/types.d.ts` (`package.json` `"./stock/types"` export)
- `src/stock/client/index.tsx` → bundled to `lib/client.js` (`package.json` `"./client"` export; 3-level depth `../../../lib/typert.remote-client.js` is relied upon by `tests/vitest.stock.config.mjs`)

## Read-Only Upstream Vendored Zones (Do Not Rewrite)

The following subtrees carry upstream `LICENSE` and `SOURCES.*` manifests harvested into `lib/notices/` by `workspace/scripts/build-stock-projects.mjs`:

- `src/stock/client/compat/` (`chat/`, `input/`, `user-text/`)
- `src/stock/model/pi/`
- `src/stock/model/provider-sdk/`
- SDK-sourced capability slices under `src/stock/client/` (`capabilities/{changes,deliverables,native,pickers}/`, `native/`, `subagent/`)

Keep changes strictly outside these vendored zones unless performing an explicit, documented upstream sync.
