---
id: 10637
title: "Distinguish guest module resolution from URL and file loading"
status: in-progress
assignee: ttraenkler/codex
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10620, 10630, 10635]
---

# Guest module formats and protocols

## Implementation Plan

- Compare require, require.resolve, import and import.meta.resolve using
  the same specifiers in Node 24.24.0 and in both WASI runtimes.
- Reuse the pinned URL scheme checks, extension rules and error factories.
  Keep resolution separate from loading and attribute validation.
- Exercise unknown and real builtins, missing files, arbitrary extensions,
  extensionless copies and unsupported URL schemes.

## Implementation

- Guest URL resolution remains independent of loading. A load-cache miss
  uses the pinned Node extension table, URL extname, protocol check and
  error factories. The CommonJS and ES loaders share the package type
  lookup. Registered JavaScript can load under a nonstandard extension
  through CommonJS while import rejects that extension.
- Use the target builtin registry to distinguish a nonexistent node: name
  from a real builtin that the program did not link. Keep missing guest
  capabilities explicit.
- Discover JSON-quoted strings in computed specifiers within the existing
  request budget. Preserve the runtime call, reject shadowed JSON, and
  defer syntax diagnostics on embedded ES bodies until their URL loads.

## Evidence and limits

The initial 119-request program exited at node:unknown on both targets
before writing its results. On their own the ten require.resolve calls
and 34 import.meta.resolve calls already matched. The initial fix completed
all 119 comparisons on standalone and linear. The comparison checks the
outcome or error class, code and message with temporary roots normalized.
Native addons and unregistered runtime JavaScript remain outside this
comparison. No overall Node compatibility rate follows from these cases.

## Browser guard follow-up, 2027-01-01

The merge queue's required browser bundle test failed at
[the guard job](https://github.com/loopdive/js2/actions/runs/53119695137/job/164491938352).
Reproduce the three missing exports on the unchanged guard. Generate
public builtin spellings from the pinned guest module registry instead of
the compiler host. Decode data URL bytes with the platform UTF-8 decoder.
Verify bare, scheme-only and unavailable names, malformed UTF-8, BOM and
base64 inputs alongside the original browser test.

The unchanged browser bundle suite went from 3/4 at `8a54da3b4ea0`
to 4/4 after merging `91ba0134e259` and fixing the host imports. All
four guest format tests passed. The 140 generated spellings matched
Node v24.24.0's builtinModules and isBuiltin in both directions.

## CommonJS loader regression check, 2027-01-01

[The root tests](https://github.com/loopdive/js2/actions/runs/53132549025/job/164532219705)
reported one failure among the 84 CommonJS cases. Compare the five
unsupported uses on main and the PR. Check which source operation the
prepared benchmark refuses independently of the generated function name.
Keep the separate execution check that the compiled module traps even
inside a JavaScript try block.

Both main at `b9bfd629fe78` and this branch at `7400b3642be8` failed the
same case. The internal name had gained a body suffix. Returning the
benchmark refusal unchanged lets the test assert its stage directly.
The separate compilation must report exactly one abort with the expected
code and source operation. The rewritten graph must fail at the unsupported
scheme, and WebAssembly instantiation must still trap.

All five focused cases passed on both trees. Changing only the expected
operation from __dirname to __filename in a temporary copy failed at the
diagnostic check. The complete loader graph suite passed 84/84 on this
branch and the browser and guest format suites passed 4/4 each.
