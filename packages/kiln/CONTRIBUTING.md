# Contributing

## Commit messages

Commits on `main` must follow [Conventional Commits](https://www.conventionalcommits.org/):

```
fix: correct off-by-one in loop budget check
feat: add gate skipIf support
feat!: rename loop.maxIterations to loop.budget

BREAKING CHANGE: workflows using maxIterations must rename the field
```

This isn't a style preference — `release-please` (repo-root `.github/workflows/release-please.yml`)
parses these prefixes to decide whether a release is needed and what
version bump it gets. A commit with no recognized prefix is silently
excluded from the changelog and doesn't trigger a release.

- `fix:` → patch bump
- `feat:` → minor bump
- `feat!:` or a `BREAKING CHANGE:` footer → major bump
- `chore:`, `docs:`, `refactor:`, `test:` → no release, but still shown in the changelog under their own heading

## Working on the web UI

The UI is a React 19 single-page app in `packages/kiln/ui/`, styled with Tailwind and shadcn components. The server
(`src/serve.ts`) sends the same HTML shell (`src/ui-shell.ts`) for every page route, plus JSON from `/api/...`. The
shell loads the bundle that Vite writes to `packages/kiln/assets/app/` (gitignored).

- `npm run build:ui` builds the bundle once. `npm run build` runs it before `tsc`.
- `npm run dev:ui` rebuilds on every save. Run it next to `kiln serve` (or `npm run dev` from the repo root) and refresh
  the browser.
- `npm run typecheck` checks `src/`, `test/` and `ui/` (`tsconfig.ui.json`).
- A page that shows Pipeline for every URL means `assets/app/` is stale. Run `npm run build:ui` after pulling changes
  under `ui/`.
- Server tests must not need the bundle, because CI does not build it. To test the way CI does, delete `assets/app/`
  and run `npm test`. A test that needs a stylesheet or token reads `ui/styles.css`, not the built file.
- Logic a node test has to reach (formatting, form validation) lives in `ui/lib/*.ts` with no React or `@/` imports, so
  the tests import it as `../ui/lib/<name>.js`.
- `components.json` points the shadcn CLI at `ui/`. It reads aliases from `tsconfig.json`, not `tsconfig.ui.json`, so
  check the imports and folder of anything `npx shadcn add` writes.
- The three themes (`dark`, `light`, `gruvbox`) are `[data-theme]` blocks in `ui/styles.css`. A new theme needs a block
  there, an id in `src/theme.ts`, and an accent in `src/favicon.ts` (a test keeps that one in step).

## Releasing

Repo-root `.release-please-manifest.json` is the last released version of
each package (`packages/kiln`, `packages/yak`). That package's `package.json`
carries the same version. After that baseline, nothing is tagged by hand:

1. Merge Conventional Commits to `main` as normal.
2. `release-please` opens (or updates) a Release PR per package that bumps
   `packages/kiln/package.json` or `packages/yak/package.json`, the matching
   version in the root `package-lock.json`, and `.release-please-manifest.json`,
   and writes that package's `CHANGELOG.md`, from every unreleased commit
   since the last release.
3. Merge that PR when you want to ship. The merge creates the git tag
   (`kiln-v*` or `yak-v*`) and the GitHub Release.
4. That tag push does not run publish. release-please tags with
   `GITHUB_TOKEN`, which cannot trigger other workflows, and the tags are
   `kiln-v*` and `yak-v*` rather than `v*`. The release-please workflow
   dispatches repo-root `.github/workflows/publish.yml` on `main` only when
   a kiln release was cut, and `.github/workflows/publish-yak.yml` on `main`
   only when a yak release was cut.
5. `publish.yml` checks out `main`, typechecks, tests, builds, and runs
   `npm publish -w @lchase/kiln --provenance --access public`. Auth is npm
   trusted publishing (OIDC): the job sets `id-token: write` and installs
   `npm >= 11.5.1`. There is no `NPM_TOKEN` secret.
   `@lchase/yak` is not published by that workflow. `publish-yak.yml` does
   the same for `npm publish -w @lchase/yak --provenance --access public`.
   `workflow_dispatch` on either workflow is only a manual fallback.

If release-please reports "no user facing commits found — skipping," it
means nothing since the last release used a recognized prefix — expected,
not a bug.

The first publish of `@lchase/kiln` cannot be that workflow. Trusted
publishing is configured on a package that already exists, and this repo
starts at `0.1.0` with no npm release yet. Publish `0.1.0` once from a
checkout of `main` (`npm publish --access public`, as the `@lchase` scope
owner), then add a GitHub Actions trusted publisher for `publish.yml` that
is allowed to run `npm publish`. Later releases are the flow above.
