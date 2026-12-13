#!/bin/sh
set -eu

version="${STACKDIFF_VERSION:-latest}"
bin_dir="${STACKDIFF_BIN_DIR:-$HOME/.local/bin}"
releases="${STACKDIFF_DOWNLOAD_URL:-https://github.com/cblokkeel/stackdiff/releases}"

fail() {
  echo "stackdiff: $*" >&2
  exit 1
}

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) fail "no build for $(uname -s)" ;;
esac

case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) fail "no build for $(uname -m)" ;;
esac

if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1"; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1"; }
else
  fail "needs sha256sum or shasum to check the download"
fi

if [ "$version" = latest ]; then
  url="$releases/latest/download"
else
  url="$releases/download/$version"
fi
binary="stackdiff-$os-$arch"

mkdir -p "$bin_dir"
tmp="$(mktemp -d "$bin_dir/.stackdiff.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT

curl -fsSL "$url/$binary" -o "$tmp/$binary" || fail "could not download $url/$binary"
curl -fsSL "$url/checksums.txt" -o "$tmp/checksums.txt" || fail "could not download $url/checksums.txt"

expected="$(awk -v name="$binary" '$2 == name { print $1 }' "$tmp/checksums.txt")"
actual="$(sha256 "$tmp/$binary" | awk '{ print $1 }')"
[ -n "$expected" ] || fail "checksums.txt has no line for $binary; nothing installed"
[ "$actual" = "$expected" ] || fail "checksum mismatch for $binary (expected $expected, got $actual); nothing installed"

chmod +x "$tmp/$binary"
mv "$tmp/$binary" "$bin_dir/stackdiff"

echo "installed $("$bin_dir/stackdiff" --version) to $bin_dir/stackdiff"
"$bin_dir/stackdiff" skill install

case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) echo "add $bin_dir to your PATH: export PATH=\"$bin_dir:\$PATH\"" ;;
esac
