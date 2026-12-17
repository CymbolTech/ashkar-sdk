#!/usr/bin/env bash
# One-time npm setup for the @ashkarhq packages. Safe to re-run: every step checks first.
#
#   1. Logs in to npmjs.com (opens your browser).
#   2. Shows the email npm publishes on your packages and offers to change it.
#   3. Publishes packages that have never been on npm (npm only allows trusted
#      publishing to be configured for a package that already exists).
#   4. Trusts .github/workflows/release.yml in CymbolTech/ashkar-sdk to publish every package.
#   5. Offers to make the GitHub repo public (npm provenance requires a public repo).
#   6. Offers to push release tags for packages whose local version is newer than npm's.
#
# Run from anywhere:  bash scripts/setup-npm-publishing.sh
set -euo pipefail

REPO="CymbolTech/ashkar-sdk"
WORKFLOW="release.yml"
ENVIRONMENT="npm"
REGISTRY="https://registry.npmjs.org/"
NODE_VERSION="22.23.4"
NPM_VERSION="12.2.3"

# short-name|directory|nx project, in dependency order (node before its adapters).
PACKAGES=(
  "browser|packages/browser-sdk|browser-sdk"
  "node|packages/node-sdk|node-sdk"
  "react|packages/react|react-sdk"
  "vue|packages/vue|vue-sdk"
  "express|packages/express-sdk|express-sdk"
  "nestjs|packages/nestjs-sdk|nestjs-sdk"
  "nextjs|packages/nextjs-sdk|nextjs-sdk"
)

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
ask() { # ask "question" -> returns 0 for yes
  local reply
  read -r -p "  $1 [y/N] " reply
  [[ "$reply" =~ ^[Yy]$ ]]
}

bold "Preparing Node $NODE_VERSION and npm $NPM_VERSION"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
source "$NVM_DIR/nvm.sh"
nvm use "$NODE_VERSION" >/dev/null || nvm install "$NODE_VERSION"
npm_() { npx -y --registry="$REGISTRY" "npm@$NPM_VERSION" --registry="$REGISTRY" "$@"; }
info "node $(node -v), npm $(npm_ --version 2>/dev/null)"

for tool in gh git; do
  command -v "$tool" >/dev/null || { echo "Missing $tool"; exit 1; }
done

# ---------------------------------------------------------------- 1. login
bold "1. npm login"
if user="$(npm_ whoami 2>/dev/null)"; then
  info "Logged in as $user"
else
  info "Opening npmjs.com in your browser to log in..."
  npm_ login --auth-type=web
  user="$(npm_ whoami)"
  info "Logged in as $user"
fi

# ---------------------------------------------------------------- 2. email
bold "2. Public email on your npm account"
info "npm shows this address on every package you publish."
current_email="$(npm_ profile get email 2>/dev/null || echo unknown)"
info "Current: $current_email"
if ask "Change it (e.g. to a dev@ashkarhq.ir address)?"; then
  read -r -p "  New email: " new_email
  npm_ profile set email "$new_email"
  info "Updated. npm will send a verification mail to the new address."
fi

# ------------------------------------------------- helpers for package state
pkg_name() { node -p "require('./$1/package.json').name"; }
pkg_version() { node -p "require('./$1/package.json').version"; }
npm_version() { npm_ view "$1" version 2>/dev/null || true; } # empty when never published

# ------------------------------------------------- 3. first publish
bold "3. First publish for packages that are not on npm yet"
first=()
for entry in "${PACKAGES[@]}"; do
  IFS='|' read -r short dir project <<<"$entry"
  name="$(pkg_name "$dir")"
  if [ -z "$(npm_version "$name")" ]; then first+=("$entry"); fi
done
if [ "${#first[@]}" -eq 0 ]; then
  info "All packages already exist on npm."
else
  for entry in "${first[@]}"; do
    IFS='|' read -r _ dir _ <<<"$entry"
    info "Never published: $(pkg_name "$dir")@$(pkg_version "$dir")"
  done
  info "These are published once from this machine (without provenance);"
  info "every later release goes through GitHub Actions with provenance."
  if ask "Publish them now?"; then
    npm ci --registry="$REGISTRY" --no-audit --no-fund
    for entry in "${first[@]}"; do
      IFS='|' read -r short dir project <<<"$entry"
      info "Building and testing $project..."
      NX_DAEMON=false npx nx run-many --target=typecheck,test,build --projects="$project" --outputStyle=static >/dev/null
      (cd "$dir" && npm_ publish --access public)
      info "Published $(pkg_name "$dir")@$(pkg_version "$dir")"
    done
  else
    info "Skipped. Trusted publishing cannot be set up for these until they exist."
  fi
fi

# ------------------------------------------------- 4. trusted publishing
bold "4. Trust $REPO/.github/workflows/$WORKFLOW to publish"
for entry in "${PACKAGES[@]}"; do
  IFS='|' read -r _ dir _ <<<"$entry"
  name="$(pkg_name "$dir")"
  if [ -z "$(npm_version "$name")" ]; then
    info "$name: not on npm, skipped"
    continue
  fi
  if npm_ trust list "$name" 2>/dev/null | grep -q "$REPO"; then
    info "$name: already trusted"
    continue
  fi
  npm_ trust github "$name" --repository "$REPO" --file "$WORKFLOW" \
    --environment "$ENVIRONMENT" --allow-publish --yes >/dev/null
  info "$name: trusted"
done

# ------------------------------------------------- 5. repo visibility
bold "5. GitHub repository visibility"
visibility="$(gh repo view "$REPO" --json visibility --jq .visibility)"
info "$REPO is $visibility"
if [ "$visibility" != "PUBLIC" ]; then
  info "npm provenance only works from a public repository, so releases fail until it is public."
  if ask "Make $REPO public now? Anyone will be able to read it."; then
    gh repo edit "$REPO" --visibility public --accept-visibility-change-consequences
    info "$REPO is now public."
  else
    info "Left private. Re-run this script when you are ready."
  fi
fi

# ------------------------------------------------- 6. release tags
bold "6. Release packages whose local version is newer than npm"
tags=()
for entry in "${PACKAGES[@]}"; do
  IFS='|' read -r short dir _ <<<"$entry"
  name="$(pkg_name "$dir")"
  local_v="$(pkg_version "$dir")"
  remote_v="$(npm_version "$name")"
  if [ -n "$remote_v" ] && [ "$remote_v" != "$local_v" ] &&
    [ "$(printf '%s\n%s\n' "$remote_v" "$local_v" | sort -V | tail -1)" = "$local_v" ]; then
    info "$name: npm $remote_v -> local $local_v"
    tags+=("$short@$local_v")
  fi
done
if [ "${#tags[@]}" -eq 0 ]; then
  info "Nothing to release."
elif [ "$(gh repo view "$REPO" --json visibility --jq .visibility)" != "PUBLIC" ]; then
  info "Skipped: the repo must be public first."
else
  git fetch -q origin main
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
    info "Skipped: local HEAD is not origin/main. Push or pull first."
  elif ask "Push tags ${tags[*]} to start the release workflow?"; then
    for tag in "${tags[@]}"; do
      git tag "$tag" 2>/dev/null || true
      git push -q origin "$tag"
      info "Pushed $tag"
    done
    info "Watch progress: gh run watch --repo $REPO"
  fi
fi

bold "Done."
