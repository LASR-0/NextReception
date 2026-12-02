# Trivy, for the image workflow (.github/workflows/image.yml). It runs from
# its own image, pinned by digest, not through aquasecurity/trivy-action,
# whose tags were rewritten to malicious commits in March 2026
# (GHSA-69fq-xp46-6x23).
#
# Updated by hand (decision D42), not by Dependabot: Dependabot has no
# release dates for ghcr.io, so its 7-day cooldown wouldn't apply. Trivy's
# vulnerability database is fetched fresh on every run, so an older Trivy
# still sees new advisories. To update, pick a release at least 7 days old
# that GitHub shows as immutable, then pin its image's digest:
#
#   gh api repos/aquasecurity/trivy/releases --jq '.[:5][] | .tag_name + " " + .published_at + " immutable=" + (.immutable|tostring)'
#   docker buildx imagetools inspect ghcr.io/aquasecurity/trivy:<version> --format '{{json .Manifest.Digest}}'
FROM ghcr.io/aquasecurity/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb
