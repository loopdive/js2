# Packages

The compiler is moving out of `src/` into packages of this repository: the IR, every front end and every
backend get one each (project-lead decision of 2027-01-01). The published package stays the one bundle
`@loopdive/js2`. Plan, measured cut and order: [#10820](../plan/issues/10820-packages-frame.md) and the
coordination PR #8775.

| package                       | folder                    | what it is                                    |
| ----------------------------- | ------------------------- | --------------------------------------------- |
| `@loopdive/js2-core`          | `src/`                    | what has not moved yet; the name is temporary |
| `@loopdive/js2-frontend-c`    | `packages/frontend-c/`    | C to the shared IR                            |
| `@loopdive/js2-frontend-python` | `packages/frontend-python/` | Python to the shared IR, with its library |
| `@loopdive/js2-frontend-rust` | `packages/frontend-rust/` | rustc's MIR to the shared IR                  |

`packages/js2wasm/` is something else: the published proxy `js2wasm`, which re-exports `@loopdive/js2`. It is no
part of the compiler and has no link.

## What a package is

A folder with three things:

- `package.json` with `"private": true` and `"type": "module"`. Its `exports` say which modules other packages may
  import: `"./x.js": "./src/x.ts"`, with one `*` where a whole folder is open. Its `dependencies` name the packages
  it imports, as `"workspace:*"`.
- its modules in `src/`. The size, lint, format and ratchet gates read `packages/*/src` as they read `src/`.
- a link `packages/node_modules/<name>` that leads to the folder. The link is tracked in git.

## How to write an import

| the importing file          | a module of another package                         |
| --------------------------- | --------------------------------------------------- |
| below `packages/`           | by name: `@loopdive/js2-core/ir/builder.js`         |
| in `src/`, a test, a script | by path: `../../packages/frontend-c/src/program.js` |

Inside one package an import is a relative path, as before.

The reason for the two forms: Node, TypeScript, vite and esbuild look for a name in the `node_modules` folders
above the importing file, and the links stand above the packages only. They do not stand in the root's
`node_modules`, because worktrees share that folder (`scripts/provision-worktree-deps.sh`): a link there would lead
every worktree into the sources of one checkout. So a checkout resolves its own packages, and no install step is
needed after a package is added. A link folder inside `src/` would work for names too, but every tool that walks
`src/` recursively would follow it.

## What holds the rules

- `pnpm run check:package-imports`, in the pre-push ratchets and in the merge queue. A package imports only the
  packages that its manifest lists and only the modules that they export. Below `packages/` it names them, and it
  never imports a file that is in no package.
- `scripts/compiler-boundaries.json` still describes `src/`. There an import of a package is an edge to an external
  package: the `externalPackages` row of the package says which layers may import it.
- For git and CI "the compiler changed" means a change in `src/` or in `packages/`: `COMPILER_PATHS` in
  `scripts/lib/workspace-packages.mjs` for the scripts, and the workflows spell out both (the test262 triggers, the
  speed lane, the comparison of both compilers, the npm sample calls).

## Moving a folder into a package

1. Write `packages/<name>/package.json` and add a row to `packages/moves.json`: what moves, and the package. What moves is
   `src/<folder>`, or `src/<folder>/<start>*` for the files whose names start so; these go into `<folder>/` of the package.
2. `node scripts/move-to-package.mjs` moves the tracked files with `git mv`, adds the link and rewrites every import that
   crosses the new boundary, in `src/`, the packages, the tests and the scripts.
   It prints the modules that are not exported yet and the files that still name the old folder as text.
3. Add to the manifests what `pnpm run check:package-imports` reports.
4. In `scripts/compiler-boundaries.json` remove the rows of the moved folder and add the package's
   `externalPackages` row.
5. Follow the files that the tool printed: a gate that knows the folder by its path must know the new one. For a
   folder of a budgeted layer that is `scripts/lib/layer-budget.mjs`, in the same PR, or the move reads as the
   layer shrinking.
6. Show that nothing else changed: the emitted Wasm of the scoped tests, and for the published package a build
   (`pnpm run build`) compared with one of `main`.

A branch that was open during any move merges `main` and runs the same command: it moves the files that the branch added to
an old folder and rewrites the imports that the branch added. That holds, too, where git has merged the branch's changes into
the moved files and their new imports still have the old paths.

## What follows from the layout

- **Published declarations.** A declaration in the bundle cannot name a private package. The declarations of
  `packages/<name>/src/x.ts` stand at `dist/packages/<name>/x.d.ts`, and every module is named by the path between
  two such places (`scripts/build/declaration-places.mjs`).
- **Prebuilt test sources.** `.test-src/` repeats the layout of the repository, with the links and a manifest for
  each package, so a test loads one instance of a module however it is reached (`scripts/lib/prebuilt-src.mjs`).

## Limits

- A checkout needs a file system with symbolic links (on Windows: `git config core.symlinks true`).
- Some gates still measure `src/` only: `check:import-cycles` and `check:prepared-closure` (one graph of imports),
  `check:ir-layering`, `check:jstag-seam`, `check:flat-dir-budget`, the layers of `check:loc-budget` and the boundary
  inventory. A folder that one of them measures moves together with the change that teaches the gate. The front
  ends of C and Rust have no cycle between their files (measured 2027-01-01), and their imports are held by their
  manifests now.
- `@loopdive/js2-core` and each front end list each other as a dependency, because `src/` still holds both the
  driver, which imports every front end, and the IR, which every front end imports. That ends when the driver and
  the IR are packages of their own.
