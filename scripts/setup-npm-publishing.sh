#!/usr/bin/env bash
# One-time npm setup for the @ashkarhq packages. Safe to re-run: every step checks first.
#
#   1. Logs in to npmjs.com as an account that can publish @ashkarhq (opens your browser).
#   2. Shows the email npm publishes on your packages and can change it.
#   3. Publishes packages that have never been on npm (npm only allows trusted
#      publishing to be configured for a package that already exists). For @ashkarhq/cli and its
#      platform packages it uses the binaries from the latest successful CI run on main.
#   4. Trusts .github/workflows/release.yml in CymbolTech/ashkar-sdk to publish every package.
#   5. Can make the GitHub repo public (npm provenance requires a public repo).
#   6. Can push release tags for packages whose local version is newer than npm's.
#
# Usage:
#   bash scripts/setup-npm-publishing.sh [options]
#
# In a normal terminal the script asks before each change. Without a terminal (for example when
# started from Claude Code with "!"), it only does the steps you pass as flags:
#   --email=ADDRESS    change the public email on your npm account
#   --publish-first    publish packages that are not on npm yet
#   --make-public      make CymbolTech/ashkar-sdk public
#   --release          push release tags for packages newer than npm
#   --all              --publish-first --make-public --release
# Step 4 (trusted publishing) always runs; it changes nothing that is already set up.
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

OPT_EMAIL="" OPT_PUBLISH_FIRST="" OPT_MAKE_PUBLIC="" OPT_RELEASE=""
for arg in "$@"; do
  case "$arg" in
    --email=*) OPT_EMAIL="${arg#--email=}" ;;
    --publish-first) OPT_PUBLISH_FIRST=yes ;;
    --make-public) OPT_MAKE_PUBLIC=yes ;;
    --release) OPT_RELEASE=yes ;;
    --all) OPT_PUBLISH_FIRST=yes OPT_MAKE_PUBLIC=yes OPT_RELEASE=yes ;;
    -h | --help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg (see --help)"; exit 2 ;;
  esac
done

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

bold() { printf '\n\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
INTERACTIVE=no
[ -t 0 ] && INTERACTIVE=yes

# confirm "question" "flag value" "flag name" -> 0 to go ahead
confirm() {
  if [ -n "$2" ]; then return 0; fi
  if [ "$INTERACTIVE" = yes ]; then
    local reply
    read -r -p "  $1 [y/N] " reply
    [[ "$reply" =~ ^[Yy]$ ]]
    return
  fi
  info "Skipped: no terminal to ask in. Re-run with $3 to do this step."
  return 1
}

bold "Preparing Node $NODE_VERSION and npm $NPM_VERSION"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
source "$NVM_DIR/nvm.sh"
nvm use "$NODE_VERSION" >/dev/null || nvm install "$NODE_VERSION"
export npm_config_registry="$REGISTRY"
# npm 12.2.3 only parses `trust` correctly when every option uses the --flag=value form.
npm_() { npx -y "npm@$NPM_VERSION" "$@"; }
info "node $(node -v), npm $(npm_ --version 2>/dev/null)"
for tool in gh git; do
  command -v "$tool" >/dev/null || { echo "Missing $tool"; exit 1; }
done

# @ashkarhq/cli and the platform packages it installs; released by a cli@<version> tag.
CLI_DIR="packages/cli"
CLI_PLATFORMS=(linux-x64 linux-arm64 darwin-x64 darwin-arm64 win32-x64)
CLI_NAMES=("@ashkarhq/cli")
for platform in "${CLI_PLATFORMS[@]}"; do CLI_NAMES+=("@ashkarhq/cli-$platform"); done

pkg_name() { node -p "require('./$1/package.json').name"; }
pkg_version() { node -p "require('./$1/package.json').version"; }
npm_version() { npm_ view "$1" version 2>/dev/null || true; } # empty when never published

# ---------------------------------------------------------------- 1. login
bold "1. npm login"
# The account that may publish is whoever already has write access to an existing package.
publisher=""
for entry in "${PACKAGES[@]}"; do
  IFS='|' read -r _ dir _ <<<"$entry"
  name="$(pkg_name "$dir")"
  if [ -n "$(npm_version "$name")" ]; then
    publisher="$(npm_ view "$name" maintainers --json 2>/dev/null |
      node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const m=JSON.parse(s||"[]");const a=Array.isArray(m)?m:[m];console.log(a.map(x=>typeof x==="string"?x.split(" ")[0]:x.name).join(" "))})')"
    break
  fi
done
[ -n "$publisher" ] && info "Accounts that can publish @ashkarhq today: $publisher"

user="$(npm_ whoami 2>/dev/null || true)"
if [ -n "$user" ] && { [ -z "$publisher" ] || [[ " $publisher " == *" $user "* ]]; }; then
  info "Logged in as $user"
else
  if [ -n "$user" ]; then
    info "npm on this machine is logged in as $user, which cannot publish @ashkarhq. Logging out."
    npm_ logout >/dev/null 2>&1 || true
  fi
  info "Log in in your browser${publisher:+ as one of: $publisher}"
  npm_ login --auth-type=web
  user="$(npm_ whoami)"
  if [ -n "$publisher" ] && [[ " $publisher " != *" $user "* ]]; then
    echo "  Logged in as $user, which still cannot publish @ashkarhq. Stopping."
    exit 1
  fi
  info "Logged in as $user"
fi

# ---------------------------------------------------------------- 2. email
bold "2. Public email on your npm account"
info "npm shows this address on every package you publish."
info "Current: $(npm_ profile get email 2>/dev/null || echo unknown)"
new_email="$OPT_EMAIL"
if [ -z "$new_email" ] && [ "$INTERACTIVE" = yes ]; then
  read -r -p "  New email (Enter to keep the current one): " new_email
elif [ -z "$new_email" ]; then
  info "To change it, re-run with --email=dev@ashkarhq.ir (or another project address)."
fi
if [ -n "$new_email" ]; then
  npm_ profile set email "$new_email"
  info "Updated. npm sends a verification mail to the new address."
fi

# ------------------------------------------------- 3. first publish
bold "3. First publish for packages that are not on npm yet"
first=()
for entry in "${PACKAGES[@]}"; do
  IFS='|' read -r _ dir _ <<<"$entry"
  if [ -z "$(npm_version "$(pkg_name "$dir")")" ]; then first+=("$entry"); fi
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
  if confirm "Publish them now?" "$OPT_PUBLISH_FIRST" "--publish-first"; then
    npm ci --no-audit --no-fund
    for entry in "${first[@]}"; do
      IFS='|' read -r _ dir project <<<"$entry"
      info "Building and testing $project..."
      NX_DAEMON=false npx nx run-many --target=typecheck,test,build --projects="$project" \
        --outputStyle=static >/dev/null
      (cd "$dir" && npm_ publish --access=public)
      info "Published $(pkg_name "$dir")@$(pkg_version "$dir")"
    done
  fi
fi

# The CLI's packages are built from binaries CI made, so they are published from those.
cli_missing=()
for name in "${CLI_NAMES[@]}"; do
  if [ -z "$(npm_version "$name")" ]; then cli_missing+=("$name"); fi
done
if [ "${#cli_missing[@]}" -gt 0 ]; then
  info "Never published: ${cli_missing[*]} ($(pkg_version "$CLI_DIR"))"
  if confirm "Publish the CLI packages now, from the binaries of the latest CI run on main?" \
    "$OPT_PUBLISH_FIRST" "--publish-first"; then
    run_id="$(gh run list --repo "$REPO" --workflow ci.yml --branch main --status success \
      --limit 1 --json databaseId --jq '.[0].databaseId')"
    [ -n "$run_id" ] || { echo "  No successful CI run on main to take binaries from."; exit 1; }
    work="$(mktemp -d)"
    gh run download "$run_id" --repo "$REPO" --pattern 'cli-*' --dir "$work/binaries"
    node "$CLI_DIR/scripts/assemble.mjs" "$work/binaries" "$work/npm"
    for dir in "${CLI_PLATFORMS[@]}" cli; do
      name="$(node -p "require(process.argv[1]).name" "$work/npm/$dir/package.json")"
      if [ -n "$(npm_version "$name")" ]; then continue; fi
      (cd "$work/npm/$dir" && npm_ publish --access=public)
      info "Published $name from CI run $run_id"
    done
    rm -rf "$work"
  fi
fi

# ------------------------------------------------- 4. trusted publishing
bold "4. Trust $REPO/.github/workflows/$WORKFLOW to publish"
trust_names=()
for entry in "${PACKAGES[@]}"; do
  IFS='|' read -r _ dir _ <<<"$entry"
  trust_names+=("$(pkg_name "$dir")")
done
trust_names+=("${CLI_NAMES[@]}")
for name in "${trust_names[@]}"; do
  if [ -z "$(npm_version "$name")" ]; then
    info "$name: not on npm yet, skipped"
    continue
  fi
  # `npm trust list` needs two-factor, so check without it: only a trusted workflow can publish a
  # version with a provenance attestation, so one on the latest version means trust is in place.
  if [ -n "$(npm_ view "$name" dist.attestations.provenance.predicateType 2>/dev/null)" ]; then
    info "$name: already trusted (latest version published by CI)"
    continue
  fi
  # Not silenced: npm may ask you to approve the change in your browser (two-factor). stderr is
  # copied to a file so an "already exists" conflict (E409) counts as trusted, not as a failure.
  # stdout stays on the terminal (fd 3); only stderr goes through tee. pipefail keeps npm's status.
  trust_log="$(mktemp)"
  trust_status=0
  { npm_ trust github "$name" --file="$WORKFLOW" --repository="$REPO" \
    --environment="$ENVIRONMENT" --allow-publish=true --yes=true 2>&1 1>&3 3>&- |
    tee "$trust_log" >&2; } 3>&1 || trust_status=$?
  if [ "$trust_status" -eq 0 ]; then
    info "$name: trusted"
  elif grep -q "E409" "$trust_log"; then
    info "$name: already trusted"
  else
    rm -f "$trust_log"
    echo "Could not trust $name; fix the error above and re-run."
    exit 1
  fi
  rm -f "$trust_log"
done

# ------------------------------------------------- 5. repo visibility
bold "5. GitHub repository visibility"
visibility="$(gh repo view "$REPO" --json visibility --jq .visibility)"
info "$REPO is $visibility"
if [ "$visibility" != "PUBLIC" ]; then
  info "npm provenance only works from a public repository, so releases fail until it is public."
  if confirm "Make $REPO public now? Anyone will be able to read it." "$OPT_MAKE_PUBLIC" "--make-public"; then
    gh repo edit "$REPO" --visibility public --accept-visibility-change-consequences
    info "$REPO is now public."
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
cli_local="$(pkg_version "$CLI_DIR")"
cli_remote="$(npm_version "@ashkarhq/cli")"
if [ -n "$cli_remote" ] && [ "$cli_remote" != "$cli_local" ] &&
  [ "$(printf '%s\n%s\n' "$cli_remote" "$cli_local" | sort -V | tail -1)" = "$cli_local" ]; then
  info "@ashkarhq/cli: npm $cli_remote -> local $cli_local"
  tags+=("cli@$cli_local")
fi
if [ "${#tags[@]}" -eq 0 ]; then
  info "Nothing to release."
elif [ "$(gh repo view "$REPO" --json visibility --jq .visibility)" != "PUBLIC" ]; then
  info "Skipped: the repo must be public first."
else
  git fetch -q origin main
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
    info "Skipped: local HEAD is not origin/main. Push or pull first."
  elif confirm "Push tags ${tags[*]} to start the release workflow?" "$OPT_RELEASE" "--release"; then
    for tag in "${tags[@]}"; do
      git tag "$tag" 2>/dev/null || true
      git push -q origin "$tag"
      info "Pushed $tag"
    done
    info "Watch progress: gh run watch --repo $REPO"
  fi
fi

bold "Done."
