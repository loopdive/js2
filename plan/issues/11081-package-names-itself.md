---
id: 11081
title: "A package that imports itself by name gets another copy from node_modules"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: resolver
goal: npm-library-support
sprint: Backlog
related: [6855, 11027, 11039]
---

# #11081 — a package's own name

## Problem

```js
// packages/zod/src/v4/classic/tests/object.test.ts, in the package "zod" 4.6.7
import * as z from "zod/v4";
```

Node looks at the importer's own package first, where it has `exports` (PACKAGE_SELF_RESOLVE). js2 took the nearest
`node_modules/zod`. The tests of zod 4.6.7 therefore ran compiled against zod 4.4.3, which another package had brought. The score of 1,752 of 2,572 (2027-01-02) is of that mixture: functions that
4.4.3 does not have, such as `z.creditCard`, count as failures.

## Implementation Plan

- `src/resolve.ts`: `packageNamed` answers the package that a name means: the importer's own, else the nearest in
  `node_modules`. It replaces `findPackageRoot`, and takes the manifest from `packageScope`, which `resolvePackageExports`
  read a second time by itself. That walk now ends at a `node_modules` folder, as Node's does.

### Acceptance criteria

- The same file as Node for a package's own name, with and without a subpath, and for a package without `exports`.
- One reader of `package.json` for `type`, `imports`, `exports` and the name.

## Result

Test: `tests/issue-11081-package-names-itself.test.ts`.

Left, as before this change:

- For a subpath that the package does not export, or an exported file that is not there (a checkout that was not built), Node
  throws; js2 goes on to look in `node_modules`.
- The resolver for `resolve.consumerDrivenBarrels` and for a `require` in an ES module does not read `exports`, so it does
  not know a package's own name either.

Changed on purpose: `exports` comes before the `paths` of a tsconfig.json for a package's own name too, as for all others.
