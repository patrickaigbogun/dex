#!/usr/bin/env bash
set -euo pipefail

# Dex installer
# Usage:
#   curl -fsSL https://framework.dexx.systems/install.sh | bash
#   DEX_VERSION=v0.2.0 curl -fsSL https://framework.dexx.systems/install.sh | bash
#   DEX_HOME=~/.dex curl -fsSL https://framework.dexx.systems/install.sh | bash

DEX_REPO="${DEX_REPO:-patrickaigbogun/dex}"
if [[ ! "${DEX_REPO}" =~ ^[a-zA-Z0-9._-]+/[a-zA-Z0-9._-]+$ ]] || [[ "${DEX_REPO}" == *".."* ]]; then
  echo "Invalid DEX_REPO: ${DEX_REPO}" >&2
  exit 1
fi

DEX_VERSION="${DEX_VERSION:-latest}"
if [[ "${DEX_VERSION}" == *".."* ]]; then
  echo "Invalid DEX_VERSION: ${DEX_VERSION}" >&2
  exit 1
fi
DEX_HOME="${DEX_HOME:-${HOME}/.dex}"
DEX_BIN_DIR="${DEX_INSTALL_DIR:-${DEX_HOME}/bin}"
DEX_SITE_URL="${DEX_SITE_URL:-https://framework.dexx.systems}"
DEX_SITE_URL="${DEX_SITE_URL%/}"

_DEX_CLEANUP_PATHS=()
_dex_cleanup() {
  local p
  for p in "${_DEX_CLEANUP_PATHS[@]+"${_DEX_CLEANUP_PATHS[@]}"}"; do
    if [[ -n "${p}" && -e "${p}" ]]; then
      rm -rf "${p}" 2>/dev/null || true
    fi
  done
}
trap _dex_cleanup EXIT

DEX_MIN_BUN_VERSION="1.2.0"
DEX_RECOMMENDED_BUN_VERSION="1.4.4"
DEX_SUPPORTED_BUN_MAJOR="1"

DEX_INSTALL_BUN="${DEX_INSTALL_BUN:-}"
if [[ -n "${DEX_INSTALL_BUN}" ]]; then
  case "${DEX_INSTALL_BUN}" in
    global|isolated|skip) ;;
    *)
      echo "Invalid DEX_INSTALL_BUN: ${DEX_INSTALL_BUN} (expected: global, isolated, or skip)" >&2
      exit 1
      ;;
  esac
fi

uname_s="$(uname -s)"
uname_m="$(uname -m)"

case "${uname_s}" in
  Linux) os="linux" ;;
  Darwin) os="darwin" ;;
  MINGW*|MSYS*|CYGWIN*)
    echo "Windows is not supported by this installer. Use install.ps1 or the .exe asset from GitHub Releases." >&2
    exit 1
    ;;
  *)
    echo "Unsupported OS: ${uname_s}" >&2
    exit 1
    ;;
esac

case "${uname_m}" in
  x86_64|amd64) arch="x64" ;;
  aarch64|arm64) arch="arm64" ;;
  *)
    echo "Unsupported architecture: ${uname_m}" >&2
    exit 1
    ;;
esac

asset="dex-${os}-${arch}"
base="https://github.com/${DEX_REPO}/releases"

# Resolve tag name if latest
resolved_tag="${DEX_VERSION}"
if [[ "${DEX_VERSION}" == "latest" ]]; then
  if command -v curl >/dev/null 2>&1; then
    tag_api=$(curl -fsSL "https://api.github.com/repos/${DEX_REPO}/releases/latest" 2>/dev/null | grep '"tag_name":' | head -n1 | sed -E 's/.*"([^"]+)".*/\1/' || true)
    if [[ -n "${tag_api}" ]]; then
      resolved_tag="${tag_api}"
    fi
  fi
fi

if [[ ! "${resolved_tag}" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]] || [[ "${resolved_tag}" == *".."* ]]; then
  echo "Invalid resolved tag: ${resolved_tag}" >&2
  exit 1
fi

if [[ "${resolved_tag}" == "latest" ]]; then
  url="${base}/latest/download/${asset}"
else
  url="${base}/download/${resolved_tag}/${asset}"
fi

version_dir="${DEX_HOME}/versions/${resolved_tag}"
mkdir -p "${version_dir}" "${DEX_BIN_DIR}"
out="${version_dir}/dex"

echo "Installing Dex (${asset}) from ${DEX_REPO}@${resolved_tag} -> ${out}" >&2

download_file() {
  local src_url="$1"
  local dest_path="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -# -fL "${src_url}" -o "${dest_path}"
  elif command -v wget >/dev/null 2>&1; then
    wget --show-progress -qO "${dest_path}" "${src_url}"
  else
    echo "Missing downloader: install curl or wget" >&2
    exit 1
  fi
}

# prefer curl; fallback to wget
tmp_out="${out}.tmp.$$"
_DEX_CLEANUP_PATHS+=("${tmp_out}")
download_file "${url}" "${tmp_out}"

chmod +x "${tmp_out}"
mv -f "${tmp_out}" "${out}"

# Link ~/.dex/current -> ~/.dex/versions/<version>
current_link="${DEX_HOME}/current"
rm -f "${current_link}"
ln -sfn "${version_dir}" "${current_link}"

# Link ~/.dex/bin/dex -> ~/.dex/current/dex
bin_link="${DEX_BIN_DIR}/dex"
rm -f "${bin_link}"
ln -s "${current_link}/dex" "${bin_link}"

echo "Installed Dex ${resolved_tag} to ${out}" >&2
echo "Active symlink: ${bin_link}" >&2

is_interactive() {
  { true < /dev/tty; } 2>/dev/null
}

resolve_bun_target() {
  local target=""
  if [[ "${os}" == "linux" ]]; then
    if [[ "${arch}" == "arm64" ]]; then
      target="linux-aarch64"
    else
      target="linux-x64"
    fi
    if [[ -f /etc/alpine-release ]]; then
      target="${target}-musl"
    fi
    if [[ "${target}" == linux-x64* ]] && ! grep -qi 'avx2' /proc/cpuinfo 2>/dev/null; then
      target="${target}-baseline"
    fi
  elif [[ "${os}" == "darwin" ]]; then
    if [[ "${arch}" == "arm64" ]]; then
      target="darwin-aarch64"
    elif [[ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" == "1" ]]; then
      target="darwin-aarch64"
    else
      target="darwin-x64"
      local cpu_features
      cpu_features="$(sysctl -n machdep.cpu.leaf7_features 2>/dev/null || true)"
      if [[ "${cpu_features}" != *"AVX2"* ]]; then
        target="darwin-x64-baseline"
      fi
    fi
  fi
  echo "${target}"
}

install_bun_global() {
  echo "Installing Bun v${DEX_RECOMMENDED_BUN_VERSION} globally..." >&2
  if command -v curl >/dev/null 2>&1; then
    DO_NOT_TRACK=1 curl -fsSL https://bun.sh/install | DO_NOT_TRACK=1 bash -s -- "bun-v${DEX_RECOMMENDED_BUN_VERSION}"
  elif command -v wget >/dev/null 2>&1; then
    DO_NOT_TRACK=1 wget -qO- https://bun.sh/install | DO_NOT_TRACK=1 bash -s -- "bun-v${DEX_RECOMMENDED_BUN_VERSION}"
  else
    echo "Missing downloader: install curl or wget" >&2
    exit 1
  fi
}

install_bun_isolated() {
  local bun_target
  bun_target="$(resolve_bun_target)"
  local zip_url="https://github.com/oven-sh/bun/releases/download/bun-v${DEX_RECOMMENDED_BUN_VERSION}/bun-${bun_target}.zip"
  local isolated_bin_dir="${DEX_HOME}/runtime/bun/bin"
  local isolated_bun="${isolated_bin_dir}/bun"
  local tmp_dir
  tmp_dir="$(mktemp -d)"
  _DEX_CLEANUP_PATHS+=("${tmp_dir}")

  echo "Installing Dex-isolated Bun v${DEX_RECOMMENDED_BUN_VERSION} (${bun_target}) to ${isolated_bun}..." >&2

  local tmp_zip="${tmp_dir}/bun.zip"
  if ! download_file "${zip_url}" "${tmp_zip}"; then
    echo "Failed to download isolated Bun archive from ${zip_url}" >&2
    exit 1
  fi

  local extracted_bin="${tmp_dir}/bun-${bun_target}/bun"
  if command -v unzip >/dev/null 2>&1; then
    unzip -oq "${tmp_zip}" "bun-${bun_target}/bun" -d "${tmp_dir}"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c "import zipfile, sys; z = zipfile.ZipFile(sys.argv[1]); z.extract(sys.argv[2], sys.argv[3])" "${tmp_zip}" "bun-${bun_target}/bun" "${tmp_dir}"
  else
    echo "Missing extractor: install unzip (or python3) to install isolated Bun." >&2
    exit 1
  fi

  if [[ ! -f "${extracted_bin}" ]]; then
    echo "Extracted Bun binary not found in archive." >&2
    exit 1
  fi

  mkdir -p "${isolated_bin_dir}"
  mv -f "${extracted_bin}" "${isolated_bun}"
  chmod +x "${isolated_bun}"
  ln -sfn "${isolated_bun}" "${isolated_bin_dir}/bunx"
  rm -rf "${tmp_dir}"

  local installed_ver
  installed_ver="$(DO_NOT_TRACK=1 "${isolated_bun}" --version 2>/dev/null | head -n1 | tr -d '\r' || true)"
  echo "Installed Dex-isolated Bun v${installed_ver:-${DEX_RECOMMENDED_BUN_VERSION}} to ${isolated_bun} (global PATH and shell profiles unchanged)." >&2
}

check_and_manage_bun() {
  local bun_bin=""
  if [[ -x "${DEX_HOME}/runtime/bun/bin/bun" ]]; then
    bun_bin="${DEX_HOME}/runtime/bun/bin/bun"
  elif command -v bun >/dev/null 2>&1; then
    bun_bin="$(command -v bun)"
  elif [[ -x "${HOME}/.bun/bin/bun" ]]; then
    bun_bin="${HOME}/.bun/bin/bun"
  fi

  # Case 1: Bun not installed
  if [[ -z "${bun_bin}" ]]; then
    if [[ -n "${DEX_INSTALL_BUN}" ]]; then
      case "${DEX_INSTALL_BUN}" in
        global) install_bun_global ;;
        isolated) install_bun_isolated ;;
        skip) echo "Skipping Bun installation (DEX_INSTALL_BUN=skip)." >&2 ;;
      esac
      return
    fi

    if is_interactive; then
      echo "" >&2
      echo "Bun (>= ${DEX_MIN_BUN_VERSION}, ${DEX_SUPPORTED_BUN_MAJOR}.x) was not found. Dex requires Bun." >&2
      echo "Choose how to install Bun:" >&2
      echo "  [1] Install Bun globally" >&2
      echo "  [2] Install a Dex-isolated Bun in ${DEX_HOME}/runtime/bun" >&2
      echo "  [3] Skip" >&2
      printf "Enter choice [1-3] (default: 3): " >&2
      local bun_choice=""
      read -r bun_choice </dev/tty || bun_choice=""
      case "${bun_choice}" in
        1) install_bun_global ;;
        2) install_bun_isolated ;;
        3|"") echo "Skipping Bun installation." >&2 ;;
        *) echo "Unrecognized choice '${bun_choice}'; skipping Bun installation." >&2 ;;
      esac
    else
      echo "" >&2
      echo "Notice: Bun was not found. Dex requires Bun >= ${DEX_MIN_BUN_VERSION} (${DEX_SUPPORTED_BUN_MAJOR}.x)." >&2
      echo "Install Bun globally:" >&2
      echo "  DO_NOT_TRACK=1 curl -fsSL https://bun.sh/install | bash" >&2
      echo "Or re-run this installer with DEX_INSTALL_BUN=isolated or DEX_INSTALL_BUN=global:" >&2
      echo "  DEX_INSTALL_BUN=isolated curl -fsSL ${DEX_SITE_URL}/install.sh | bash" >&2
    fi
    return
  fi

  local bun_ver_raw=""
  bun_ver_raw="$(DO_NOT_TRACK=1 "${bun_bin}" --version 2>/dev/null | head -n1 | tr -d '\r' || true)"

  local bun_version=""
  local is_bun_supported=0
  if [[ "${bun_ver_raw}" =~ ^v?([0-9]+)\.([0-9]+)\.([0-9]+) ]]; then
    local bun_major="${BASH_REMATCH[1]}"
    local bun_minor="${BASH_REMATCH[2]}"
    local bun_patch="${BASH_REMATCH[3]}"
    bun_version="${bun_major}.${bun_minor}.${bun_patch}"

    local min_major min_minor min_patch
    IFS='.' read -r min_major min_minor min_patch <<< "${DEX_MIN_BUN_VERSION}"
    if (( 10#${bun_major} == 10#${DEX_SUPPORTED_BUN_MAJOR} )); then
      if (( 10#${bun_minor} > 10#${min_minor} )) || { (( 10#${bun_minor} == 10#${min_minor} )) && (( 10#${bun_patch} >= 10#${min_patch} )); }; then
        is_bun_supported=1
      fi
    fi
  fi

  # Case 2: Bun installed and within supported range
  if (( is_bun_supported == 1 )); then
    echo "Bun v${bun_version} detected (supported by Dex)." >&2
    return
  fi

  # Case 3: Bun installed, older than 1.2.0 or different major
  echo "" >&2
  if [[ -n "${bun_version}" ]]; then
    echo "Warning: Bun v${bun_version} detected at ${bun_bin}. Dex requires Bun >= ${DEX_MIN_BUN_VERSION} (${DEX_SUPPORTED_BUN_MAJOR}.x)." >&2
  else
    echo "Warning: Bun at ${bun_bin} returned unrecognized version '${bun_ver_raw:-unknown}'. Dex requires Bun >= ${DEX_MIN_BUN_VERSION} (${DEX_SUPPORTED_BUN_MAJOR}.x)." >&2
  fi
  echo "Upgrading global Bun could introduce breaking changes in existing projects." >&2

  if [[ -n "${DEX_INSTALL_BUN}" ]]; then
    case "${DEX_INSTALL_BUN}" in
      isolated) install_bun_isolated ;;
      global) install_bun_global ;;
      skip) echo "Skipping Bun setup (DEX_INSTALL_BUN=skip)." >&2 ;;
    esac
    return
  fi

  if is_interactive; then
    echo "" >&2
    echo "Choose an option:" >&2
    echo "  [1] Install a Dex-isolated Bun (${DEX_HOME}/runtime/bun/bin/bun) so existing projects using global Bun are unaffected" >&2
    echo "  [2] Upgrade global Bun" >&2
    echo "  [3] Skip for now" >&2
    printf "Enter choice [1-3] (default: 3): " >&2
    local bun_choice=""
    read -r bun_choice </dev/tty || bun_choice=""
    case "${bun_choice}" in
      1) install_bun_isolated ;;
      2) install_bun_global ;;
      3|"") echo "Skipping Bun setup." >&2 ;;
      *) echo "Unrecognized choice '${bun_choice}'; skipping Bun setup." >&2 ;;
    esac
  else
    echo "Non-interactive session: exiting without modifying global Bun." >&2
    echo "To install a Dex-isolated Bun, re-run with DEX_INSTALL_BUN=isolated; to upgrade global Bun, use DEX_INSTALL_BUN=global." >&2
  fi
}

check_and_manage_bun

# Check if ~/.dex/bin is in PATH
case ":${PATH}:" in
  *":${DEX_BIN_DIR}:"*) ;;
  *)
    echo "" >&2
    echo "To add dex to your PATH, add the following to your shell profile (~/.bashrc, ~/.zshrc, etc.):" >&2
    echo "  export PATH=\"${DEX_BIN_DIR}:\$PATH\"" >&2
    ;;
esac

echo "" >&2
echo "Next:" >&2
echo "  dex --help" >&2
