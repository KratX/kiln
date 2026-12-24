variable "cloudflare_api_token" {
  type      = string
  sensitive = true
}

variable "cloudflare_account_id" {
  type = string
}

variable "gcp_project_id" {
  type = string
}

variable "gcp_region" {
  type    = string
  default = "us-central1"
}

variable "control_plane_image" {
  type        = string
  description = "Digest-pinned container image for kiln-control-plane"
}

variable "pages_project_name" {
  type    = string
  default = "kiln-ide"
}

variable "preview_pages_project_name" {
  type    = string
  default = "kiln-previews"
}

variable "r2_logs_bucket_name" {
  type    = string
  default = "kiln-build-logs"
}
