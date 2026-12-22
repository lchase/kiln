# Kiln

Monorepo for the packages below. Kiln and yak each keep their own version and changelog.

- [`@lchase/kiln`](packages/kiln) — run a workflow on any registered repo. [README](packages/kiln/README.md).
- [`@lchase/yak`](packages/yak) — agentic workflow engine. [README](packages/yak/README.md).
- [`@lchase/kiln-2`](packages/kiln-2) — Kiln 2.0, in progress and unpublished. [README](packages/kiln-2/README.md).

```bash
npm install
npm test
```

To work on Kiln while using it, `npm run dev` builds both packages, rebuilds on save, and runs `kiln serve` on
http://127.0.0.1:4100, restarting it after each rebuild. Use it instead of linking or reinstalling the CLI.

Node.js >= 22.12. `npm i -g @lchase/kiln` still installs the published CLI. Contributing: [packages/kiln/CONTRIBUTING.md](packages/kiln/CONTRIBUTING.md).
