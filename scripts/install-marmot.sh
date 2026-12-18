#!/usr/bin/env bash
# Installs the Marmot CLI the community checks run, after checking its release is signed by Marmot's own release workflow. Usage: scripts/install-marmot.sh <version> <directory>
set -euo pipefail

version="$1"
dir="$2"
case "$(uname -s)/$(uname -m)" in
  Linux/x86_64) platform=linux_amd64 ;;
  Linux/aarch64 | Linux/arm64) platform=linux_arm64 ;;
  Darwin/x86_64) platform=darwin_amd64 ;;
  Darwin/arm64) platform=darwin_arm64 ;;
  *) echo "No Marmot release for $(uname -s)/$(uname -m)" >&2 && exit 1 ;;
esac
mkdir -p "$dir"
base="https://github.com/marmotdata/marmot/releases/download/v${version}"
archive="marmot_${version}_${platform}.tar.gz"
checksums="marmot_${version}_checksums.txt"
for file in "$archive" "$checksums" "${checksums}.sigstore.json"; do
  curl -fsSL --retry 3 -o "${dir}/${file}" "${base}/${file}"
done
cosign verify-blob \
  --bundle "${dir}/${checksums}.sigstore.json" \
  --certificate-identity "https://github.com/marmotdata/marmot/.github/workflows/release.yaml@refs/tags/v${version}" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  "${dir}/${checksums}" >/dev/null
(cd "$dir" && grep " ${archive}\$" "$checksums" | sha256sum -c - >/dev/null)
tar -xzf "${dir}/${archive}" -C "$dir" marmot
"${dir}/marmot" version
