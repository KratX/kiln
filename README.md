# Kiln

> **A \$0-forever, provider-agnostic ephemeral code sandbox and GitHub repo preview engine.**

[![Live IDE](https://img.shields.io/badge/Live%20IDE-kiln--iap.pages.dev-f59e0b?style=flat-square&logo=cloudflarepages&logoColor=white)](https://kiln-iap.pages.dev/)
[![Control Plane](https://img.shields.io/badge/Control%20Plane-Cloudflare%20Workers-f38020?style=flat-square&logo=cloudflare&logoColor=white)](https://kiln.kartikrawat9.workers.dev/healthz)
[![CI](https://github.com/KratX/kiln/actions/workflows/ci.yml/badge.svg)](https://github.com/KratX/kiln/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-zinc.svg?style=flat-square)](LICENSE)

**Kiln** combines two execution modes inside a single TypeScript monorepo—decoupled behind swappable adapter interfaces so you get container-grade isolation without locking into a single cloud provider:

- **Mode A ("Fast Path") — Multi-Language Code Runner**
  - **24/7 zero-cost browser execution:** JavaScript (isolated Blob Web Worker) + Python 3.12 (warm-reused Pyodide `v0.27.7` WebAssembly Worker) with zero server RAM and hard timeouts.
  - **Native server sandbox (`kiln-worker`):** Python 3.12, Node 22 (JS/TS), Go 1.24, and C++20 (`g++` two-phase compile + run) inside single-use warm containers hardened with **`gVisor` (`runsc`)**, `ReadonlyRootfs`, `NetworkMode: 'none'`, `MemorySwap === Memory`, integer `NanoCpus`, `CapDrop: ['ALL']`, `no-new-privileges`, and a `64 KB` streaming kill cap.
- **Mode B ("Build Path") — Automated GitHub Repo Previews**
  - Builds are **offloaded to GitHub Actions** (`build-preview.yml`) using **Railpack + BuildKit** so runtime workers never absorb `3–4 GB` build spikes.
  - **Static repos** deploy directly to **Cloudflare Pages** (`*.kiln-previews.pages.dev`, `0 MB` worker RAM, automatic TLS).
  - **Full-stack repos** push digest-pinned OCI images (`@sha256:...`) to **GHCR**, pulled by outbound **pull-based `kiln-worker` nodes** onto isolated per-preview Docker bridge networks (`10.200.0.0/16`) with `DOCKER-USER` egress firewalling, dynamic Caddy `@id` routes, and real JSON access log idle tracking.

> **Live Demo:** **[https://kiln-iap.pages.dev/](https://kiln-iap.pages.dev/)** *(API health: [`/healthz`](https://kiln.kartikrawat9.workers.dev/healthz))*
>
> **Note:** Kiln is under active development. See the status table below for what runs 24/7 today vs. what requires an online `kiln-worker` node.

---

## Live Status

| Capability | Status | Runs On |
| :--- | :--- | :--- |
| Web IDE (Monaco, Console, Telemetry Bar, Snippets UI) | **Live 24/7** | Cloudflare Pages (`output: 'export'`) |
| JavaScript Instant Runner | **Live 24/7** | Browser isolated Blob Web Worker |
| Python 3.12 Instant Runner | **Live 24/7** | Browser warm Pyodide `v0.27.7` WASM Worker |
| Saved Snippets CRUD | **Live 24/7** | Cloudflare Workers + Neon Postgres |
| Control Plane API + Rate Limiting + Pull Queue | **Live 24/7** | Cloudflare Workers (Hono) + Upstash Redis |
| Static GitHub Repo Previews (`*.pages.dev`) | **Live 24/7** | GitHub Actions → Cloudflare Pages + HMAC callback |
| Native TS / Go / C++20 Server Runs (`gVisor`) | **Built & Verified** | Requires online `kiln-worker` (local Docker or Linux VM) |
| Full-Stack Container Previews (`gVisor` + Caddy) | **Built & Ready** | Requires online Linux VM (`infra/scripts/setup-vm.sh`) |

---

## Architecture

```mermaid
flowchart TB
    Browser["Browser IDE (kiln-web: Next.js Static Export + Monaco)"]
    Wasm["Browser Runners (JS Blob Worker + Warm Pyodide WASM)"]
    Pages["Cloudflare Pages (IDE + Static Previews *.pages.dev)"]
    EdgeCP["Control Plane (Cloudflare Workers / Hono - or Fastify Dockerfile)"]
    Upstash["Upstash Redis (Rate Limit + Pull Queue + jti Replay Cache)"]
    Neon["Neon Postgres (snippets, deployments, run_metrics)"]
    GHA["GitHub Actions (build-preview.yml: Railpack + BuildKit)"]
    GHCR["GHCR (Immutable @sha256 OCI Images)"]

    subgraph Worker["kiln-worker (Outbound Pull-Based - Behind Any NAT / Cloud VM)"]
        Daemon["Worker Daemon (Ed25519 JWT + dockerode + Reaper)"]
        ModeA["Mode A Pool (gVisor runsc + NetworkMode none)"]
        ModeB["Mode B Previews (Per-Preview Bridges + DOCKER-USER Firewall)"]
        Caddy["Caddy v2 (Loopback Admin :2019 + @id Routes + JSON Logs)"]
    end

    Browser --> Pages
    Browser -->|"JS / Python (24/7)"| Wasm
    Browser -->|"REST API"| EdgeCP
    EdgeCP --> Upstash
    EdgeCP --> Neon
    EdgeCP -->|"workflow_dispatch"| GHA
    GHA -->|"Static Bundle"| Pages
    GHA -->|"Push Digest"| GHCR
    GHA -->|"HMAC-SHA256 Callback"| EdgeCP
    Daemon -->|"Outbound Claim (Ed25519 JWT)"| EdgeCP
    Daemon -->|"Pull by Digest"| GHCR
    Daemon --> ModeA
    Daemon --> ModeB
    Daemon --> Caddy
    Caddy -.->|"Access Log Tail (lastActive)"| Daemon
```

### Pluggable Interfaces (`@kiln/shared`)

| Interface | Active / Default Adapter | Alternative Adapters |
| :--- | :--- | :--- |
| **`CodeRunner`** | Browser Blob Worker / Pyodide WASM + `gVisor` `kiln-worker` | Modal (serverless container credits) |
| **`PreviewBuilder`** | GitHub Actions (`Railpack` / `BuildKit` → GHCR / Pages) | Local in-worker BuildKit (`profileB`) |
| **`PreviewHost`** | Cloudflare Pages (static) + `gVisor` container (`full-stack`) | Any pull-based Docker/`gVisor` host |
| **`PreviewIngress`** | `caddy-duckdns` (cloud VM) + `quick-tunnel` (local dev) | `cf-tunnel` (Cloudflare Named Tunnel) |

---

## Security & Hardening Highlights

- **Zero host port exposure for previews:** Each full-stack preview gets a dedicated bridge network allocated from `10.200.0.0/16`; Caddy joins the bridge to proxy by container DNS.
- **Explicit `DOCKER-USER` egress firewall** ([kiln-docker-user.sh](infra/firewall/kiln-docker-user.sh)): Drops `169.254.0.0/16` (cloud IMDS), RFC1918, CGNAT, and SMTP (`25/465/587`) from preview subnets—since `enable_icc=false` alone does not block host metadata SSRF.
- **Corrected Docker Engine hardening** ([host-config.ts](apps/worker/src/instant/host-config.ts)): `Runtime: 'runsc'`, `ReadonlyRootfs: true`, `MemorySwap === Memory` (swap disabled), integer `NanoCpus`, `CapDrop: ['ALL']`, `SecurityOpt: ['no-new-privileges:true']`, and capped log rotation.
- **No shell interpolation:** Mode A streams source files into `/tmp` tmpfs via fixed-argv `tee` over stdin (bypassing Docker's `400 container rootfs is marked read-only` limitation on `putArchive` without relaxing `ReadonlyRootfs`).
- **Real-time output flood protection:** Streaming byte counter aborts and kills containers immediately past `64 KB` stdout/stderr.
- **Supply-chain & Git hardening:** Strict `https://github.com/<owner>/<repo>` URL regex, reserved-slug blocking, `core.hooksPath=/dev/null`, `core.symlinks=false`, `--no-recurse-submodules`, symlink rejection on static uploads, and mandatory `@sha256:<64-hex>` image digest pinning.
- **Zero-trust auth:** Short-lived (`≤60s`) Ed25519 JWTs for outbound pull workers with atomic `jti` replay protection (`SET NX EX` in Upstash), HMAC-SHA256 verified GitHub Actions callbacks, and sandboxed preview iframes (`sandbox="allow-scripts allow-forms allow-popups"`, omitting `allow-same-origin`).
- **Database scale-to-zero:** `/healthz` never queries Neon Postgres, preserving its free compute-hour budget.

---

## Verification

Tested end-to-end across local unit tests, live Docker exploit tests, and the deployed Cloudflare/Neon/Upstash stack:

- **Monorepo test suite:**
  - `@kiln/shared` — **12/12** passed (schemas, URL/slug/digest validation, Docker API invariants, path-traversal guard, UTF-8 truncation)
  - `@kiln/worker` — **10/10** passed (`HostConfig` hardening, config guardrails, Ed25519 JWTs, Caddy `@id` CRUD, log tailer, digest/disk puller, reaper)
  - `@kiln/control-plane` — **7/7** passed (both Hono Cloudflare Workers + Fastify server integration tests, replay rejection, atomic single-claim `/api/run` round-trip)
  - `@kiln/security-tests` — **4/4** static policy invariant tests passed + **live Docker exploit suite passed (5/5, 0 orphan containers)** verifying air-gap/IMDS blocking, infinite loop timeout (`5s`), `500 MB` OOM bomb, `os.fork()` bomb (`PidsLimit: 32`), `64 KB` stdout flood kill, and read-only rootfs.
- **Live edge round-trips verified:**
  - Python 3.12 via Cloudflare Workers → Upstash queue → local `kiln-worker` → Docker: `warm_hit`, `queueWaitMs: 1 ms`, `execMs: 194 ms`.
  - Static preview via GitHub Actions → Cloudflare Pages → HMAC callback → Neon: `HTTP 200` live HTML response.

---

## Workspace Layout

```text
kiln/
├── apps/
│   ├── web/              # Next.js 15 static-export IDE (Cloudflare Pages)
│   ├── control-plane/    # Dual runtime: Hono Cloudflare Worker (cf-worker.ts) + Fastify/Dockerfile
│   └── worker/           # Outbound pull-based kiln-worker (gVisor pool, digest puller, ingress, reaper)
├── packages/
│   └── shared/           # @kiln/shared: Zod schemas, adapter interfaces, runtime profiles, RESOURCE_CAPS
├── infra/
│   ├── caddy/            # xcaddy DuckDNS DNS-01 build, production & local Caddyfiles
│   ├── docker/           # Hardened daemon.json (10.200.0.0/16 pool, gVisor runsc, log caps)
│   ├── firewall/         # Persistent DOCKER-USER iptables script + systemd unit
│   ├── scripts/          # Ubuntu 24.04 VM bootstrap (setup-vm.sh) + kiln-worker.service
│   └── terraform/        # Cloudflare Pages/R2 + GCP Cloud Run IaC skeleton
├── tests/
│   └── security/         # Static policy invariants + opt-in live Docker exploit suite
├── .github/workflows/    # ci.yml + build-preview.yml (offloaded Railpack/BuildKit builder)
├── docs/                 # blueprint.md (v2.1 spec) + deployment.md (step-by-step runbook)
└── docker-compose.yml    # Local Postgres 16, Redis 7, and Caddy loopback Admin API
```

---

## API Reference (`kiln-control-plane`)

| Method | Route | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/healthz` | Public | Lightweight liveness check (never hits Neon Postgres) |
| `POST` | `/api/run` | Rate-limited | Enqueue Mode A job for pull-based `kiln-worker` and await result |
| `POST` | `/api/deploy` | Rate-limited | Validate repo/slug, resolve commit SHA, dedup cache, dispatch `build-preview.yml` |
| `GET` | `/api/deployments` | Public | List recent preview deployments |
| `GET` | `/api/deployments/:id` | Public | Fetch single deployment status & metadata |
| `GET` | `/api/deployments/:id/events` | Stream JWT *(Fastify)* | SSE event stream for deployment state & logs |
| `POST` | `/api/deployments/:id/callback` | HMAC-SHA256 | Verified completion callback from GitHub Actions |
| `DELETE` | `/api/deployments/:id` | Public | Delete deployment and enqueue preview container teardown |
| `GET/POST/DELETE` | `/api/snippets` | Public | CRUD for saved code snippets (Neon Postgres) |
| `POST` | `/api/worker/claim` | Ed25519 JWT | Atomic outbound job claim (`204` when idle, `jti` replay-protected) |
| `POST` | `/api/worker/results` | Ed25519 JWT | Report execution/preview job results |

---

## Local Development

**Prerequisites:** Node.js `>= 22`, `pnpm 10+`, and Docker Desktop / Engine (for local services or `kiln-worker`).

```bash
# 1. Install, build, typecheck, and run unit + static security tests
pnpm install
pnpm build
pnpm typecheck
pnpm test

# 2. Configure environment (copy template and generate an Ed25519 keypair)
cp .env.example .env

# 3. Optional: start local Postgres, Redis, and Caddy
docker compose up -d

# 4. Optional: start pull-based kiln-worker against your Control Plane
node --env-file=.env apps/worker/dist/index.js

# 5. Run the live Docker sandbox exploit suite
KILN_RUN_DOCKER_TESTS=true pnpm --filter @kiln/security-tests test
```

For full cloud setup and Ubuntu 24.04 `gVisor` VM provisioning, see **[docs/deployment.md](docs/deployment.md)** and **[docs/blueprint.md](docs/blueprint.md)**.

> **Cloudflare Workers note:** `cf:deploy` uses `wrangler deploy --keep-vars` so Git-triggered deployments preserve Dashboard-configured secrets/variables across pushes.

---

## Roadmap

- [x] Dual-mode TypeScript monorepo (`@kiln/shared`, `kiln-worker`, `kiln-control-plane`, `kiln-web`)
- [x] Hardened `gVisor`-ready Docker executor + verified live exploit suite (`0` leaked containers)
- [x] Zero-cost Cloudflare Pages IDE + Hono Cloudflare Workers Control Plane + Neon + Upstash
- [x] Offloaded GitHub Actions static preview pipeline (`HTTP 200` live verified)
- [x] In-browser JavaScript Worker + warm Pyodide `v0.27.7` WASM Python 3.12 runner
- [ ] In-browser TypeScript transpilation (JS + TS + Python 24/7 with zero worker VM)
- [ ] Always-on Linux VM (`gVisor` + DuckDNS Caddy) for 24/7 Go/C++ & full-stack container previews
- [ ] User authentication & per-user snippet/deployment isolation

---

## License

[MIT](LICENSE) © 2026 Kartik Rawat (`KratX`)
