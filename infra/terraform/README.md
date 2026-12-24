# Kiln Terraform IaC

Provisions the free-tier cloud resources for **Kiln**:
- **Cloudflare Pages** (`kiln-ide` static export + `kiln-previews` static preview host)
- **Cloudflare R2** (`kiln-build-logs` bucket; configure 7-day lifecycle TTL in dashboard)
- **GCP Cloud Run v2** (`kiln-control-plane`, scale-to-zero)

Upstash Redis and Neon Postgres are provisioned via their dashboards (or optional community providers) and supplied as secrets to Cloud Run and GitHub Actions.

## Usage

```bash
terraform init
terraform plan -var-file="prod.tfvars"
terraform apply -var-file="prod.tfvars"
```
