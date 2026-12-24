# Kiln

> Provider-agnostic ephemeral sandbox runner & GitHub repo preview engine.

Kiln combines two execution modes behind clean, swappable adapter interfaces so you get senior systems-engineering isolation without locking into a single free-tier cloud provider:

- **Mode A ("Fast Path")** — Dual-backend instant code execution: zero-cost **Browser Web Worker** (`javascript`) + hardened **`gVisor` (`runsc`)** worker pool (Python 3.12, Node 22 / JS / TS, Go 1.24, C++20) with `ReadonlyRootfs`, `MemorySwap === Memory`, integer `NanoCpus`, `CapDrop: ['ALL']`, `no-new-privileges`, `64 KB` streaming kill cap, and single-use warm pooling.
- **Mode B ("Build Path")** — Automated GitHub repository previews using **Railpack + BuildKit** offloaded to **GitHub Actions + GHCR** (digest-pinned `@sha256:...` pulls, zero VM build RAM). Static frontends deploy straight to **Cloudflare Pages** (`*.pages.dev`, 0 MB RAM); full-stack apps run inside **`gVisor`** containers on isolated per-preview Docker bridge networks (`10.200.0.0/16`) with `DOCKER-USER` egress firewalling, real Caddy JSON access log idle tracking, and pluggable `PreviewIngress` (`caddy-duckdns` on live cloud VM, `quick-tunnel` for local dev).

See [docs/blueprint.md](docs/blueprint.md) for the full v2.1 architecture, trust boundaries, and free-tier budgets.

## Workspace Layout

| Package | Purpose |
| :--- | :--- |
| `packages/shared` (`@kiln/shared`) | Zod contracts, adapter interfaces, Docker runtime profiles, and `RESOURCE_CAPS` |
| `apps/worker` (`@kiln/worker`) | Outbound pull-based `kiln-worker` (`gVisor` pool/executor, digest puller, ingress adapters, reaper) |
| `apps/control-plane` (`@kiln/control-plane`) | Stateless Fastify API (Ed25519 JWT + replay protection, Upstash rate limiter, Neon Drizzle schema, SSE event bus, GitHub Actions dispatcher) |
| `apps/web` (`@kiln/web`) | Static-export Next.js IDE (Monaco Editor, console, telemetry bar, sandboxed preview iframe, isolated browser runner) |
| `tests/security` (`@kiln/security-tests`) | Static policy invariant tests + opt-in live Docker exploit suite (`KILN_RUN_DOCKER_TESTS=true`) |
| `infra/` | `daemon.json`, `DOCKER-USER` firewall script/systemd unit, Caddy DuckDNS build & configs, Terraform IaC |
| `.github/workflows/` | `ci.yml` + `build-preview.yml` (offloaded Railpack/BuildKit -> GHCR / Cloudflare Pages) |

## Quickstart

```bash
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

Local services (Postgres, Redis, Caddy loopback Admin API):

```bash
docker compose up -d
```

Generate an Ed25519 keypair for Control Plane <-> Worker auth:

```bash
node -e "const {generateKeyPairSync}=require('crypto');const k=generateKeyPairSync('ed25519');console.log(k.privateKey.export({type:'pkcs8',format:'pem'}));console.log(k.publicKey.export({type:'spki',format:'pem'}));"
```

Run the live Docker sandbox exploit suite (when Docker Engine is running):

```bash
KILN_RUN_DOCKER_TESTS=true pnpm --filter @kiln/security-tests test
```
