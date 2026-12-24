# Kiln — Architecture & Technical Specification Blueprint (v2.1)

> **Project Name:** **Kiln** *(fires up ephemeral sandboxes and bakes repo previews, then clears out)*
> **Status:** Active Blueprint v2.1 — Phase 0 Scaffolded
> **Target:** \$0-Forever, Provider-Agnostic TypeScript Monorepo
> **Scope:** Dual-backend instant multi-language execution (**Mode A: Fast Path**) + automated GitHub repo preview deployments (**Mode B: Build Path** — static + full-stack)

---

## 1. Executive Summary & Evolution (v1 → v2 → v2.1)

**Kiln** separates a stateless Control Plane from pluggable execution, build, hosting, and ingress adapters. You get the senior systems-engineering flagship (**`gVisor` (`runsc`)** warm pools + **Railpack / BuildKit** OCI builds + dynamic Caddy routing + kernel/firewall hardening) **without** locking the project to Oracle Cloud Always Free ARM or a paid wildcard domain.

| Area | v1 Spec | v2.0 (Hardened) | v2.1 (**Kiln** — Hosting-Flexible) |
| :--- | :--- | :--- | :--- |
| **Brand / Repo** | `cloud-sandbox-platform` | `cloud-sandbox-platform` | **`kiln`** (`@kiln/shared`, `kiln-worker`, `kiln-control-plane`, `kiln-web`) |
| **Mode A Runner** | Single Docker/`runc` pool | `gVisor` (`runsc`) pool + API fixes | **Pluggable `CodeRunner`:** In-browser **WASM** (zero cost) + **`gVisor` worker** / **Modal** (\$30/mo credit) |
| **Mode B Builder** | Nixpacks inside Worker VM | Railpack + rootless BuildKit in VM | **Pluggable `PreviewBuilder`:** **GitHub Actions + GHCR** (zero VM build RAM) + optional in-worker **Railpack/BuildKit** |
| **Mode B Hosting** | `512 MB` container for *every* repo | Per-preview bridge + `gVisor` | **Pluggable `PreviewHost`:** **Static → Cloudflare Pages/R2** (0 RAM, `*.pages.dev`); **Full-stack → `gVisor` container** |
| **Worker Topology** | Push-only HTTP via VM tunnel | Push-only signed HTTP + direct SSE | **Pull-based outbound worker** (runs behind any NAT, home PC, micro VM, or multi-node pool) |
| **Preview Routing** | `*.preview.yourdomain.com` | 1-level wildcard domain | **Pluggable `PreviewIngress`:** Static `*.pages.dev` + DuckDNS / Quick Tunnel / DigitalPlat / EU.org / custom domain |
| **State & Pool** | Remote Upstash Redis | In-worker memory + Docker labels | Same — Upstash Redis reserved **strictly** for edge rate limiting, auth & job dispatch |
| **Isolation & SSRF** | `enable_icc=false` only | `gVisor` + `DOCKER-USER` firewall | **`gVisor` (`runsc`) locked for Mode A & Mode B** + `DOCKER-USER` egress block + GHCR digest pinning |

---

## 2. System Architecture & Trust Boundaries

```mermaid
flowchart TB
    User["Browser IDE (kiln-web: Monaco + xterm.js + PreviewFrame)"]
    WASM["In-Browser WASM Runner (Pyodide / QuickJS / WebContainers)"]
    CFPages["Cloudflare Pages / R2 (Static Export IDE + Static Previews *.pages.dev)"]
    CP["kiln-control-plane (Fastify + Drizzle: Cloud Run / Render / Workers)"]
    Redis["Upstash Redis (Edge Rate Limit + Auth + Short-Lived Job Queue)"]
    DB["Neon Postgres (Metadata + Users + Last 64KB Log Tail)"]
    GHA["GitHub Actions Builder (Railpack + BuildKit - Zero VM Build RAM)"]
    GHCR["GHCR (ghcr.io OCI Registry - Content-Addressed by Commit SHA)"]
    Modal["Optional Serverless Backend (Modal Starter: $30/mo Free Credit)"]

    subgraph WorkerHost["kiln-worker Node (Oracle ARM / AMD Micro / Fly.io / Home PC - Behind Any NAT)"]
        Worker["kiln-worker (Outbound Pull Loop + dockerode + Bounded Queues + Reaper)"]
        Caddy["Caddy v2 (Admin API 127.0.0.1:2019 + Keyed @id Routes + JSON Logs)"]
        ModeA["Mode A Pool (gVisor runsc + NetworkMode none)"]
        LocalBuild["Optional In-Worker Builder (Rootless BuildKit + Railpack)"]
        PreviewNet["Mode B Previews (gVisor runsc + Per-Preview Bridges + DOCKER-USER Firewall)"]
    end

    User -->|"Static IDE Assets"| CFPages
    User -->|"Mode A (WASM Default)"| WASM
    User -->|"REST API + Auth"| CP
    CP --> Redis
    CP --> DB
    CP -->|"Dispatch Build Workflow"| GHA
    GHA -->|"Static Bundle Upload"| CFPages
    GHA -->|"Push Signed OCI Image"| GHCR
    CP -.->|"Optional Native Mode A"| Modal
    Worker -->|"Outbound Pull Claim (Ed25519 JWT)"| CP
    Worker -->|"Pull Image by Digest"| GHCR
    Worker --> ModeA
    Worker -.-> LocalBuild
    LocalBuild -.-> PreviewNet
    Worker -->|"Keyed @id Routes"| Caddy
    Caddy -->|"Container DNS (No Host Ports)"| PreviewNet
    Caddy -.->|"JSON Access Log Tail (lastActive)"| Worker
    User -->|"Preview HTTPS (Pluggable PreviewIngress)"| Caddy
    User -->|"Static Preview (*.pages.dev)"| CFPages
```

### Trust Boundary Rules

1. **Untrusted Browser → Control Plane:** Authenticated via session/JWT, sliding-window rate-limited at Upstash Redis before touching Neon or dispatching builds/jobs.
2. **Pull-Based Worker Auth (`kiln-worker` → `kiln-control-plane`):** Outbound HTTPS long-poll (or outbound WebSocket) using a pinned worker identity credential (`Ed25519` signed JWT: `iss`, `aud: "kiln-control-plane"`, `workerId`, `exp ≤ 60s`, `jti`). Zero inbound ports required on the worker host itself.
3. **Control Plane → GitHub Actions (`PreviewBuilder`):** Triggered via GitHub App / scoped fine-grained token to build an isolated repository **outside** any runtime VM. Image artifacts pushed to GHCR are referenced **by immutable `@sha256:...` digest** when pulled by `kiln-worker`.
4. **Caddy Admin API (`127.0.0.1:2019`):** Loopback-only, never exposed to any Docker bridge. Keep Caddy's default `enforce_origin` / `Host` header validation enabled.
5. **Mode A & Mode B Containers:** Treated as fully hostile. Neither mode ever mounts `/var/run/docker.sock`, host credentials, or Control Plane tokens.

---

## 3. Pluggable Provider Interfaces (`@kiln/shared`)

| Interface | Default Free Adapter | Alternative Free Adapters |
| :--- | :--- | :--- |
| **`CodeRunner`** *(Mode A)* | **In-browser WASM** (`pyodide`, `quickjs`) + **`gVisor` `kiln-worker`** | **Modal** Starter (\$30/mo credit) serverless container runner |
| **`PreviewBuilder`** *(Mode B)* | **GitHub Actions + Railpack/BuildKit → GHCR** (`0 MB` build RAM on worker) | **In-worker rootless Railpack/BuildKit** (for 12 GB+ Oracle ARM nodes) |
| **`PreviewHost`** *(Mode B)* | **Static → Cloudflare Pages / R2** (`*.pages.dev`, 0 RAM); **Full-stack → `kiln-worker` (`gVisor`)** | **Render** (750 hrs/mo, no CC), **Koyeb** (512 MB free), **Fly.io** (\$5/mo credit w/ CC) |
| **`PreviewIngress`** *(Full-stack URLs)* | **`caddy-duckdns`** (live cloud VM) + **`quick-tunnel`** (local dev) | DigitalPlat (`dpdns.org`) · EU.org / Student Pack + Cloudflare Named Tunnel · Custom domain |

---

## 4. 2026 Free-Tier Stack & Worker Resource Budgets

| Subsystem | Profile A: Pull-Only Tiny Node (`1–2 GB` RAM, GHA Builds) | Profile B: Full Oracle ARM Node (`2 OCPU / 12 GB` RAM) |
| :--- | :--- | :--- |
| Host OS + Docker + Caddy + `kiln-worker` | ~400–600 MB | ~1.5–2.0 GB |
| Mode A Warm Pool (`gVisor`) | `0–1` lazy warm (`128–256 MB`); WASM handles simple Python/JS | `2` warm Python/Node; `1` (or lazy) Go/C++ (~1.0–1.5 GB) |
| Mode B Builder | **Offloaded to GitHub Actions (`0 MB`)** | Optional local rootless BuildKit (`1` concurrent, `3 GB` cap) |
| Mode B Full-Stack Previews | `1–2` live (`256–512 MB` each) | `4–6` live (`512 MB` RAM, `0.5` vCPU each) |
| Disk High-Water Mark | Warn `65%`, pause pulls `75%` (LRU eviction) | Warn `65%`, pause builds/pulls `75%` (LRU eviction) |

---

## 5. Locked Decisions

- **Project Name:** **Kiln** (`kiln`)
- **Builder:** **Railpack + rootless BuildKit** (Dockerfile escape hatch), **offloaded to GitHub Actions + GHCR by default** with optional in-worker adapter
- **Isolation Runtime:** **`gVisor` (`runsc`) for both Mode A and Mode B (Build Path)** on Linux (dev-only fallback to hardened `runc` on Windows/Docker Desktop)
- **Free-Hosting Flexibility:** Static preview fast path (Cloudflare Pages/R2), dual-backend `CodeRunner` (WASM + `gVisor`/Modal), outbound pull-based workers
- **Default `PreviewIngress`:** **`caddy-duckdns`** (`https://<slug>.yourname.duckdns.org`) for live **cloud VM**, and **`quick-tunnel`** (`*.trycloudflare.com`) for **local dev**

*(Full specification history preserved in the Kiln Blueprint v2.1 artifact.)*
