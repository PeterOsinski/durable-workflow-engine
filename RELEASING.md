# Releasing

Publishing uses **trusted publishing (OIDC)**: npm verifies that the publish
comes from this repository's `release.yml` workflow, so there is normally no npm
token anywhere and nothing to rotate.

The workflow still honours an `NPM_TOKEN` secret if one is set, because the
**first** version needs it — see below. Delete the secret once the Trusted
Publisher is configured.

## One-time setup (per package)

npm only allows a Trusted Publisher to be attached to a package that already
exists, so the very first version is published by hand.

1. **Publish the first version** — either way works:

   - *From CI*: add an `NPM_TOKEN` secret (an **automation** token, which may
     publish directly until roughly January 2027), then run the **Release**
     workflow with `version: 0.1.0`. Delete the secret afterwards.
   - *From your machine*: `npm login`, then `npm ci && npm publish`. You will be
     prompted for a one-time password, and no token is ever created.

2. **Attach the Trusted Publisher.** npmjs.com → the package → **Settings** →
   **Trusted Publisher** → GitHub Actions, with exactly:

   | Field | Value |
   |---|---|
   | Organization / user | `PeterOsinski` |
   | Repository | `durable-workflow-engine` |
   | Workflow filename | `release.yml` |

3. Done. Every later version publishes from CI with no credential.

> 2FA-bypass access tokens cannot change trusted-publishing settings, and from
> around January 2027 they cannot publish directly either — they may only stage
> a release for human approval. Trusted publishing avoids that path entirely.

## Routine release

Actions → **Release** → *Run workflow*:

| Input | Meaning |
|---|---|
| `bump` | `patch` / `minor` / `major` |
| `version` | exact version; overrides `bump` (used for the very first release) |
| `dry_run` | test, resolve the version and show the tarball, but publish nothing |

A run does, in order: typecheck → boundary guard → full suite on Postgres →
version bump → `npm publish --provenance` → commit the bump → annotated tag
`v<version>`.

Ordering is deliberate:

- **Tests gate everything.** A red suite publishes nothing and writes nothing.
- **The tag is created after a successful publish**, so a failed publish leaves
  no tag claiming a release that never happened. Re-running is safe.
- **A run aborts if the version is already on the registry.**
- **The bump commit is skipped when the version is unchanged** — the first
  release, for example, publishes what `package.json` already says.
- Releases are serialised by concurrency group; two bumps cannot race.

The workflow needs `contents: write` to push the bump and tag. It does **not**
need any secret.

## Versions

`0.x` rules: `^0.1.0` accepts `0.1.x` but **not** `0.2.0`. Consumers pinning a
caret range must have their dependency bumped on a minor release.

## Install-time scripts (npm 12)

npm 12 runs no dependency install scripts unless they are listed in
`allowScripts` in `package.json`. This package needs two, both development-only:

```json
"allowScripts": { "esbuild": true, "fsevents": true }
```

The published package has **no dependencies**, so consumers are unaffected.

## If a release fails

| Symptom | Cause |
|---|---|
| `ENEEDAUTH` on publish | The npm CLI is too old to speak OIDC. Needs npm >= 11.5.1 — Node 22 bundles npm 10, so the workflow upgrades npm first |
| `E404` on publish | Trusted Publisher not configured, or the workflow filename does not match `release.yml` |
| Version already published | The guard fired. Bump instead of re-releasing |
| Tests fail | Fix on `main`; nothing was published |
| Push rejected on the bump commit | `main` is protected. Either allow the bot to push, or publish without the commit |
