#!/bin/bash
set -euo pipefail

REPO="collaborator-ai/collab-public"
TMP_DIR=$(mktemp -d)

cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

OS="$(uname -s)"
ARCH="$(uname -m)"

case "$ARCH" in
  x86_64)  ARCH_LABEL="x64" ;;
  aarch64|arm64) ARCH_LABEL="arm64" ;;
  *) echo "Error: unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

echo "Fetching latest release..."
RELEASE_JSON=$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest")

case "$OS" in
  Darwin)
    ASSET_PATTERN="${ARCH_LABEL}-mac\.zip"
    DOWNLOAD_URL=$(echo "$RELEASE_JSON" \
      | grep -o "\"browser_download_url\": *\"[^\"]*${ASSET_PATTERN}\"" \
      | head -1 \
      | cut -d'"' -f4)

    if [ -z "$DOWNLOAD_URL" ]; then
      echo "Error: could not find a macOS ${ARCH_LABEL} zip in the latest release." >&2
      exit 1
    fi

    echo "Downloading $(basename "$DOWNLOAD_URL")..."
    curl -fSL --progress-bar "$DOWNLOAD_URL" -o "$TMP_DIR/Collaborator.zip"

    echo "Installing to /Applications..."
    ditto -xk "$TMP_DIR/Collaborator.zip" /Applications

    echo "Done. Opening Collaborator..."
    open /Applications/Collaborator.app
    ;;

  Linux)
    ASSET_PATTERN="${ARCH_LABEL}\.AppImage"
    DOWNLOAD_URL=$(echo "$RELEASE_JSON" \
      | grep -o "\"browser_download_url\": *\"[^\"]*${ASSET_PATTERN}\"" \
      | head -1 \
      | cut -d'"' -f4)

    if [ -z "$DOWNLOAD_URL" ]; then
      echo "Error: could not find a Linux ${ARCH_LABEL} AppImage in the latest release." >&2
      exit 1
    fi

    INSTALL_DIR="${HOME}/.local/bin"
    mkdir -p "$INSTALL_DIR"

    echo "Downloading $(basename "$DOWNLOAD_URL")..."
    curl -fSL --progress-bar "$DOWNLOAD_URL" -o "${INSTALL_DIR}/Collaborator.AppImage"
    chmod +x "${INSTALL_DIR}/Collaborator.AppImage"

    echo "Done. Installed to ${INSTALL_DIR}/Collaborator.AppImage"
    echo "Run: Collaborator.AppImage"
    ;;

  *)
    echo "Error: unsupported OS: $OS" >&2
    exit 1
    ;;
esac
