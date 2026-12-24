# Kiln — Free-Tier Deployment Runbook

This guide takes **Kiln** from local verified repo → live **\$0** deployment.

## 1. Push Repository to GitHub
1. Create a public (or private) GitHub repo named `kiln`.
2. Push this local repo:
   ```powershell
   git remote add origin https://github.com/<you>/kiln.git
   git add .
   git commit -m "feat: initial Kiln v2.1 monorepo"
   git push -u origin main
   ```
   *(Verify `.env` is NOT staged — it is gitignored.)*

## 2. Create Free-Tier Services & Collect Secrets
| Service | What to Create | Value(s) Needed |
| :--- | :--- | :--- |
| **Neon Postgres** | 1 free project (`kiln`) | `DATABASE_URL` |
| **Upstash Redis** | 1 free database (`kiln-rl`) | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` |
| **Cloudflare** | API Token (Pages Edit + R2 Edit) + Account ID | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` |
| **Cloudflare Pages** | Project `kiln-ide` (build `apps/web/out`) & `kiln-previews` | `NEXT_PUBLIC_CONTROL_PLANE_URL` |
| **DuckDNS** | Free subdomain `<name>.duckdns.org` | `DUCKDNS_DOMAIN`, `DUCKDNS_TOKEN` |
| **Control Plane** | **Render** (free 750 hrs/mo, no CC) or **GCP Cloud Run** | `PUBLIC_URL` |

Reuse the **Ed25519** keypair + `KILN_CALLBACK_SECRET` already generated in your local `.env`:
- **Control Plane env:** `KILN_JWT_PUBLIC_KEY_PEM`, `KILN_JWT_PRIVATE_KEY_PEM` (for SSE stream tokens), `KILN_CALLBACK_SECRET`, `DATABASE_URL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `GITHUB_BUILD_REPO=<you>/kiln`, `GITHUB_DISPATCH_TOKEN` (fine-grained token with `actions: write`), `CORS_ORIGIN=https://<kiln-ide>.pages.dev`, `PUBLIC_URL=https://<control-plane-host>`
- **GitHub repo secrets (`build-preview.yml`):** `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `KILN_CALLBACK_SECRET`
- **Worker VM `/etc/kiln/worker.env`:** `NODE_ENV=production`, `SANDBOX_RUNTIME_MODE=runsc`, `KILN_WORKER_PROFILE=profileB` (or `profileA` on 1–2 GB VM), `PREVIEW_INGRESS_MODE=caddy-duckdns`, `DUCKDNS_DOMAIN`, `CONTROL_PLANE_URL`, `KILN_JWT_PRIVATE_KEY_PEM`, `KILN_WORKER_ID=worker-vm-1`

## 3. Deploy Control Plane (`apps/control-plane`)
- **Option A — Render (no credit card):** New Web Service → root repo → Build: `pnpm install && pnpm --filter @kiln/shared build && pnpm --filter @kiln/control-plane build` → Start: `node apps/control-plane/dist/index.js` → Health check path: `/healthz`.
- **Option B — GCP Cloud Run:** Build & deploy container (or use `infra/terraform/`) with `min_instance_count=0`, `max_instance_count=2`.

## 4. Deploy Web IDE (`apps/web`) to Cloudflare Pages
- Connect GitHub repo → Build command: `pnpm install && pnpm --filter @kiln/shared build && pnpm --filter @kiln/web build`
- Output directory: `apps/web/out`
- Env var: `NEXT_PUBLIC_CONTROL_PLANE_URL=https://<your-control-plane-url>`

## 5. Provision Cloud VM (`kiln-worker` + `gVisor` + Caddy)
On a fresh Ubuntu 24.04 VM (Oracle Always Free ARM `2 OCPU / 12 GB` or smaller `1–2 GB` node):
```bash
sudo git clone https://github.com/<you>/kiln.git /opt/kiln
cd /opt/kiln
sudo bash infra/scripts/setup-vm.sh

# Install Node 22 + pnpm, build shared & worker
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
sudo npm install -g pnpm@10.12.4
pnpm install && pnpm --filter @kiln/shared build && pnpm --filter @kiln/worker build

# Build & run Caddy on a bridge network so kiln-worker can attach it to per-preview bridges.
# Port 2019 is published STRICTLY to host loopback (127.0.0.1:2019), never publicly.
sudo mkdir -p /var/log/caddy /etc/kiln
docker build -t kiln-caddy -f infra/caddy/Dockerfile infra/caddy
docker run -d --name kiln-caddy --restart unless-stopped \
  -p 443:443 \
  -p 127.0.0.1:2019:2019 \
  -e DUCKDNS_DOMAIN="<name>.duckdns.org" \
  -e DUCKDNS_TOKEN="<token>" \
  -v /opt/kiln/infra/caddy/Caddyfile:/etc/caddy/Caddyfile:ro \
  -v /var/log/caddy:/var/log/caddy \
  -v kiln_caddy_data:/data \
  kiln-caddy

# Enable kiln-worker
sudo cp infra/scripts/kiln-worker.service /etc/systemd/system/kiln-worker.service
sudo systemctl daemon-reload
sudo systemctl enable --now kiln-worker.service
```

> **Important:**
> - Inside the containerized `kiln-caddy`, change `admin 127.0.0.1:2019` to `admin 0.0.0.0:2019` **only** if keeping `-p 127.0.0.1:2019:2019` (Docker publishes it solely to host loopback) and verify `DOCKER-USER` blocks `10.200.0.0/16` from reaching host/gateway `:2019` — and keep Caddy's default `enforce_origin` on.
> - Point your DuckDNS record to the VM's public IP and open inbound TCP `443` (and SSH `22`). Never expose port `2019` publicly.

## 6. Post-Deploy Security Check
From the VM, run the live exploit suite against `gVisor`:
```bash
SANDBOX_RUNTIME_MODE=runsc KILN_RUN_DOCKER_TESTS=true pnpm --filter @kiln/security-tests test
```
And from inside a live Mode B preview container, verify `curl -m 2 http://169.254.169.254` and `curl -m 2 http://127.0.0.1:2019` both fail.
