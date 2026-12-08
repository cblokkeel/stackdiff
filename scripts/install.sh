#!/bin/sh
set -eu

repo="cblokkeel/stackdiff"
version="${STACKDIFF_VERSION:-latest}"
bin_dir="${STACKDIFF_BIN_DIR:-$HOME/.local/bin}"

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "stackdiff: no build for $(uname -s)" >&2; exit 1 ;;
esac

case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) echo "stackdiff: no build for $(uname -m)" >&2; exit 1 ;;
esac

if [ "$version" = latest ]; then
  url="https://github.com/$repo/releases/latest/download/stackdiff-$os-$arch"
else
  url="https://github.com/$repo/releases/download/$version/stackdiff-$os-$arch"
fi

mkdir -p "$bin_dir"
curl -fsSL "$url" -o "$bin_dir/stackdiff.download"
chmod +x "$bin_dir/stackdiff.download"
mv "$bin_dir/stackdiff.download" "$bin_dir/stackdiff"

echo "installed stackdiff to $bin_dir/stackdiff"
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) echo "add $bin_dir to your PATH to run it" ;;
esac
