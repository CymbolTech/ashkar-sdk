# @ashkarhq/cli

The Ashkar command-line tool. It creates releases, uploads JavaScript Source Maps so stack traces
point at your original code, and finalizes the release once a build succeeded. It also signs you in,
links a repository to a project and sets up the browser SDK.

```bash
npx @ashkarhq/cli --help
```

npm installs a prebuilt native binary for Linux (x64, arm64; static, so it also runs on Alpine),
macOS (x64, Apple Silicon) and Windows (x64). Node.js 18 or newer is only needed to start it.

## One-time setup, on your own machine

```bash
npx @ashkarhq/cli login                          # approve the sign-in in your browser
npx @ashkarhq/cli projects link --project <PROJECT_UUID>
npx @ashkarhq/cli ci token create --name "Production delivery" --expires-in-days 90
```

- `projects list` prints your project UUIDs. `projects link` writes `ashkar.toml` to the repository
  with the project and the Ashkar address. It holds no secret; commit it.
- `ci token create` prints a token once. It can only create releases and upload Source Maps for that
  one project, and it expires (90 days by default, 365 at most). Store it in your CI provider's
  secrets as `ASHKAR_AUTH_TOKEN`. Revoke it with `ci token revoke`.

Never pass the token as a command-line argument, and never write it into a Dockerfile, a CI file or
the repository.

## In CI: one command

```bash
npx @ashkarhq/cli deploy --dist dist --delete-after-upload -- npm run build
```

`deploy` opens a release, runs your build with `ASHKAR_RELEASE` and `VITE_ASHKAR_RELEASE` set so the
SDK reports the same release, uploads every Source Map under `dist`, deletes the uploaded `.map`
files so they are not served publicly, and finalizes the release. If any step fails, the release
stays open and the command exits non-zero.

The release name comes from `--release`, then `ASHKAR_RELEASE`, then `package.json`
(`name@version+<commit>`). Set it explicitly where `.git` is not available, such as inside
`docker build`.

### GitHub Actions

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 22
- run: npm ci
- run: npx @ashkarhq/cli deploy --dist dist --delete-after-upload -- npm run build
  env:
    ASHKAR_AUTH_TOKEN: ${{ secrets.ASHKAR_AUTH_TOKEN }}
    ASHKAR_ENVIRONMENT: production
```

### GitLab CI

Add `ASHKAR_AUTH_TOKEN` under Settings → CI/CD → Variables as masked (and hidden) and protected.

```yaml
deploy-web:
  image: node:22
  environment: production
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    - npm ci
    - npx @ashkarhq/cli deploy --dist dist --delete-after-upload -- npm run build
```

### Docker

Pass the token as a build secret. A build argument or `ENV` stays readable in the image history.

```dockerfile
# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ARG ASHKAR_RELEASE
RUN --mount=type=secret,id=ashkar_token,env=ASHKAR_AUTH_TOKEN \
    npx @ashkarhq/cli deploy --dist dist --delete-after-upload -- npm run build

FROM nginx:1.28-alpine
COPY --from=build /app/dist /usr/share/nginx/html
```

```bash
export ASHKAR_AUTH_TOKEN=...   # from your CI secrets
docker build --secret id=ashkar_token,env=ASHKAR_AUTH_TOKEN \
  --build-arg ASHKAR_RELEASE="web@1.4.0+$(git rev-parse --short HEAD)" .
```

The `# syntax` line selects a Dockerfile frontend that can expose a secret as an environment
variable (`env=`). Where the builder cannot download that frontend, mount the secret as a file
instead: `--mount=type=secret,id=ashkar_token` and `ASHKAR_AUTH_TOKEN="$(cat /run/secrets/ashkar_token)"`
in the same `RUN`.

## Step by step

For pipelines that build and upload in different jobs:

```bash
export ASHKAR_RELEASE="web@1.4.0+$(git rev-parse --short HEAD)"
npx @ashkarhq/cli releases create
VITE_ASHKAR_RELEASE="$ASHKAR_RELEASE" npm run build
npx @ashkarhq/cli sourcemaps upload dist --url-prefix /
npx @ashkarhq/cli releases finalize
```

`--url-prefix` is the path the browser loads the files from. If your assets are served from a CDN,
pass the full address, such as `--url-prefix https://cdn.example.com/static`, so it matches the
stack frames.

## Settings

| Variable             | Purpose                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------- |
| `ASHKAR_AUTH_TOKEN`  | CI token. Without it the CLI uses the login stored by `ashkar login`                    |
| `ASHKAR_PROJECT`     | Project UUID, when there is no `ashkar.toml`                                            |
| `ASHKAR_API_URL`     | Ashkar address for self-hosted installations; defaults to `https://console.ashkarhq.ir` |
| `ASHKAR_RELEASE`     | Release name                                                                            |
| `ASHKAR_ENVIRONMENT` | Environment, such as `production` or `staging`                                          |
| `ASHKAR_CLI_BINARY`  | Run this `ashkar` binary instead of the bundled one                                     |

## License

MIT
