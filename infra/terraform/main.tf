# Cloudflare Pages project for kiln-web (static export IDE, unlimited free bandwidth)
resource "cloudflare_pages_project" "ide" {
  account_id        = var.cloudflare_account_id
  name              = var.pages_project_name
  production_branch = "main"
}

# Cloudflare Pages project for Mode B static previews (*.pages.dev, 0 MB worker RAM)
resource "cloudflare_pages_project" "previews" {
  account_id        = var.cloudflare_account_id
  name              = var.preview_pages_project_name
  production_branch = "main"
}

# Optional Cloudflare R2 bucket for full ANSI build logs (free tier: 10 GB)
resource "cloudflare_r2_bucket" "build_logs" {
  account_id = var.cloudflare_account_id
  name       = var.r2_logs_bucket_name
  location   = "WNAM"
}

# Stateless Control Plane on GCP Cloud Run (scales to zero, 2M free reqs/mo)
resource "google_cloud_run_v2_service" "control_plane" {
  name     = "kiln-control-plane"
  location = var.gcp_region

  template {
    scaling {
      min_instance_count = 0
      max_instance_count = 2
    }

    containers {
      image = var.control_plane_image

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
      }

      env {
        name  = "NODE_ENV"
        value = "production"
      }
    }
  }
}
