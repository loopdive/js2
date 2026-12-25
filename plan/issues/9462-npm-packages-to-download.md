---
id: 9462
title: "npm packages as WebAssembly on the website, to run there and to download"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
language_feature: n/a
goal: platform
related: [8906, 8911]
origin: "Project lead, 2026-12-25: offer example packages such as Acorn or uuid on the website as WebAssembly modules, to download and run"
---

# #9462 — npm packages as WebAssembly on the website, to run there and to download

## Problem

The website says which npm packages compile (`npm-compat.html`), but a visitor
cannot get one: no module to download, nothing to try.

## Implementation Plan

1. `scripts/package-modules/packages.mjs` lists the packages and the functions
   each module offers. Versions and files come from the npm corpus (#8906).
2. `program.mts` writes the two sides of a module: the program that is compiled
   and the JavaScript file beside it. Only numbers cross the exports; a call and
   its result are JSON text. So a module needs neither the js2 runtime nor any
   import. Clock and randomness come from the JavaScript file as an argument.
3. `build.mts` compiles on the IR path (standalone, `compact`), refuses a module
   with a body that could not be compiled, and compares every example with Node.
   The JavaScript file carries the licenses of all packages in the module.
4. `website/public/packages/` holds the committed modules and the page. The page
   runs the same two files that it offers for download.

Reused: installation, resolution and versions of `scripts/npm-corpus`,
`compilePreparedBenchmark`. `compileInput` takes the exports of the program
instead of naming those of the corpus.

Acceptance: every example gives Node's result in Node and in a browser; no
module has an import; no duplicate of the corpus' resolution.

## Result

Nine packages, all examples equal to Node (2026-12-25, commit 79b924c8):

| Package | Module kB (gzip) | Functions |
| --- | --- | --- |
| acorn 8.19.2 | 1700 (398) | parse |
| uuid 14.0.3 | 367 (114) | v4, v7, v5, validate, version |
| js-yaml 5.6.1 | 1189 (290) | load, dump |
| markdown-it 15.2.1 | 2049 (437) | render |
| papaparse 5.7.2 | 1064 (249) | parse, unparse |
| json5 2.2.3 | 404 (124) | parse, stringify |
| semver 7.8.6 | 1227 (262) | satisfies, maxSatisfying, inc, sort |
| decimal.js 10.6.0 | 856 (232) | add, multiply, divide, squareRoot |
| tinycolor2 1.6.0 | 424 (138) | toHexString, toHsl, lighten |

Not offered, with the reason on 2026-12-25 (commit 79b924c8):

- **marked**: the compile was stopped after more than 15 minutes without a result.
- **js-sha256**, **moment**: a function body does not compile (`createHash` of
  `node:crypto`, a `require` with a computed name). Their sample calls work.

The modules are plain blobs, not LFS, like the other binaries that the site
serves. They are built by hand, not by CI; rebuild after an improvement worth
showing:

```bash
node scripts/npm-corpus/install.mjs
npx tsx scripts/package-modules/build.mts            # all, or the names of some
```

Test: `tests/issue-9462-package-modules.test.ts`.
