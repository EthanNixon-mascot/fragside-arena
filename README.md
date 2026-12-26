# Fragside Arena

Fast-paced **1v1 / 2v2 tactical arena FPS** modeled on Counter-Strike (CS:GO / CS2) and Valorant — built with **three.js** and a **128-tick authoritative Node.js server**.

Live deployment: **https://arena2.fragside.com**

## Monorepo Layout

| Workspace | Path | Role |
| --- | --- | --- |
| `@fragside/shared` | `packages/shared` | Deterministic TypeScript simulation shared by client and server: CS:GO movement (`playerMove`), `three-mesh-bvh` capsule & ray collision, surface material penetration, weapon definitions & spray patterns, 11-capsule hitboxes, MR12 + MR3 OT rules, binary wire protocol. |
| `@fragside/server` | `apps/server` | 128 Hz authoritative room simulation running one Node `worker_threads` worker per room, binary WebSocket transport (`/ws`), `/healthz`, `/api/status`, and static client hosting. |
| `@fragside/client` | `apps/client` | Vite + three.js client: main menu, full rebindable controls (keys, mouse buttons, `MWHEELUP`/`MWHEELDOWN`), CS-scale raw mouse sensitivity (`0.022°/count`), interpolated 128 Hz camera, client-side prediction & reconciliation, remote player interpolation, ESC menu & HUD. |
| `@fragside/assets` | `tools/assets` | glTF pipeline (`@gltf-transform` + `meshoptimizer`) for asset inspection (meter scale, bones, sockets, collision tags) and meshopt compression. |

See [`docs/PLAN.md`](docs/PLAN.md) for the full roadmap and [`docs/ASSET_PIPELINE.md`](docs/ASSET_PIPELINE.md) for 3D authoring rules.

## Local Development

Requires **Node.js >= 22**.

```bash
npm install

# Run typechecks across all workspaces
npm run typecheck

# Run the deterministic simulation & room test suite (Vitest)
npm test

# Terminal 1 — 128-tick authoritative server on :8080
npm run dev:server

# Terminal 2 — Vite dev server on :5173 (proxies /ws and /api to :8080)
npm run dev:client
```

Production build & single-process server:

```bash
npm run build
PORT=8080 npm start
```

## VPS Deployment (`arena2.fragside.com`)

Deploys into `/opt/fragside-arena` as container `fragside-arena2` (listening on port `80` internally on the `fragside_fragside` Docker network behind `fragside-caddy`, and bound to `127.0.0.1:8082` on the host):

```bash
curl -fsSL https://raw.githubusercontent.com/EthanNixon-mascot/fragside-arena/main/deploy/setup.sh | bash
```

Re-run the same command anytime after merging a PR to `main` to pull, rebuild, and hot-swap the container.
