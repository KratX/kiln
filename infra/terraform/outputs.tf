output "ide_subdomain" {
  value = cloudflare_pages_project.ide.subdomain
}

output "static_previews_subdomain" {
  value = cloudflare_pages_project.previews.subdomain
}

output "control_plane_url" {
  value = google_cloud_run_v2_service.control_plane.uri
}
