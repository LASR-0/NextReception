# Trivy, for the image workflow (.github/workflows/image.yml). It runs from
# its own image, pinned by digest, not through aquasecurity/trivy-action,
# whose tags were rewritten to malicious commits in March 2026
# (GHSA-69fq-xp46-6x23). This file only exists so Dependabot can propose
# newer versions, after its 7-day cooldown.
FROM ghcr.io/aquasecurity/trivy:0.76.2@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb
