#!/usr/bin/env bash
# Publish a release:  scripts/release.sh 0.2.0 [notes.md]
#
#  1. checks: on main, clean tree, up to date with origin, tests/lint pass
#  2. bumps the version in Cargo.toml / Cargo.lock / web/package.json and commits
#  3. tags vX.Y.Z, pushes, and creates the GitHub Release (notes from the file, or generated)
#
# The tag push makes CI build ghcr.io/<owner>/oci-pilot:X.Y.Z and move :latest to it; panels
# then see the new version within six hours, and auto-upgrade picks it up the next night.
set -euo pipefail

die() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }

VERSION="${1:-}"
NOTES="${2:-}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "用法：scripts/release.sh X.Y.Z [更新说明.md]"
[ -z "$NOTES" ] || [ -f "$NOTES" ] || die "找不到更新说明文件 $NOTES"
cd "$(dirname "$0")/.."

[ "$(git branch --show-current)" = "main" ] || die "请在 main 分支发布"
[ -z "$(git status --porcelain)" ] || die "工作区有未提交的改动"
git fetch -q origin
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "本地 main 和 origin/main 不一致，先 pull / push"
git rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null && die "标签 v$VERSION 已存在"

CURRENT="$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)"
newest="$(printf '%s\n%s\n' "$CURRENT" "$VERSION" | sort -V | tail -1)"
[ "$VERSION" != "$CURRENT" ] && [ "$newest" = "$VERSION" ] || die "新版本 $VERSION 必须大于当前的 $CURRENT"

say "检查：测试、clippy、前端类型与 lint"
cargo test --release -q >/dev/null
cargo clippy --release -q -- -D warnings
(cd web && npx tsc --noEmit -p . && npx eslint . >/dev/null)

say "版本号 $CURRENT → $VERSION"
sed -i "0,/^version = \"$CURRENT\"/s//version = \"$VERSION\"/" Cargo.toml
cargo update -q -p oci-pilot --offline 2>/dev/null || cargo check -q --release
(cd web && npm version "$VERSION" --no-git-tag-version --allow-same-version >/dev/null)
git add Cargo.toml Cargo.lock web/package.json web/package-lock.json
git commit -q -m "release: v$VERSION"
git tag -a "v$VERSION" -m "v$VERSION"

say "推送 main 和标签"
git push -q origin main "v$VERSION"

say "创建 GitHub Release"
if [ -n "$NOTES" ]; then
  gh release create "v$VERSION" --title "v$VERSION" --notes-file "$NOTES"
else
  gh release create "v$VERSION" --title "v$VERSION" --generate-notes
fi
echo "镜像构建进度：gh run list --workflow docker.yml --limit 2"
