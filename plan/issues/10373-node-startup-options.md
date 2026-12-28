---
id: 10373
title: "Start CommonJS programs with Node's requested warning and deprecation options"
status: done
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: m
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8549, 9319, 10363]
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Node startup options

The test runner reads `// Flags:` but the program sees an empty
`process.execArgv` and default options. On 28 December 2026 the full
Wasm run of Node v24.24.0's `parallel/test-blob-createobjecturl.js`
with the Blob implementation stopped in `test/common`. It tried to
restart with `--no-warnings` and reached the missing `process.execPath`
before the URL checks.

## Implementation Plan

- Measure which flags the pinned tests request. Check the effect of
  warning options against the pinned Node executable.
- Pass supported launch arguments per program through
  `scripts/node-lib/commonjs.mts`, both for a whole program and for
  one using an already compiled Node library. Keep the public arguments
  separate from the effective options.
- Apply the options before Node runs any user code. Keep the event
  delivery, deprecation handling and filtering in Node's own modules.
  Keep the default behavior for programs without flags.
- Use the same option selection for the test graph and internal imports.
  Preserve diagnostics about unsupported options and unresolved behavior.
- After the restart was fixed, Node's common startup code also reached
  the four Web Crypto globals on builds with crypto. Use the existing
  `internal/crypto/webcrypto` exports and Node's own lazy getter.
- The Wasm run then reached UUID generation without a random provider.
  Let the runner request just the existing secure random source. Keep
  the script goal and the synchronous timer drain. A resumable module
  needs exports which force strict mode on the user functions in the
  CommonJS wrapper.
- Provide the Web Streams constructors from Node's `stream/web`. The
  stream consumers test also asks for them via the global object.
- Exercise both library paths, warning listeners, disabled warnings,
  flag ordering and instance isolation. Run unchanged Node files in Wasm.

## Result

The loader uses the original argument list for `process.execArgv` and
an independent snapshot for Node's `internal/options`. Each program
gets its own options, even on a shared compiled library. Node's own
modules handle warnings and promise rejections. Disabling the default
reporter leaves application listeners in place.

The CommonJS runner supports `--expose-internals`, warning and deprecation
switches, repeatable `--disable-warning` and all five modes of
`--unhandled-rejections`. Other arguments stay unverified. ES module
launches and `NODE_OPTIONS` remain outside this change.

The existing Web Crypto module supplies four globals. Node's own lazy
getter checks the receiver. The 17 Web Streams constructors come from
`stream/web`. Regenerating `src/node-library/generated/node-files.ts`
initially added 19 lines and 211,688 bytes. After merging upstream
`2a1a1782fecc72`, which already includes Blob and its dependencies,
the difference is nine lines and 35,547 bytes. This generated file
is the only file over budget.

The internal `hostServices: "random"` profile imports only the random
source. It keeps the script's clock and job queue. A library compiled
with that profile has a single host slot, so a call to a timer cannot
schedule a second callback into a script that has already ended.
On a cache miss the runner checks the actual binding dependencies.
It compiles Node's implementation separately when the random binding
is present, keeping the compiler's built-in calls private to Node.
Small programs that need no host keep their single compilation.
There is no fallback generator. The other host profiles are unchanged.

## Verification

All 142 tests passed across the launch options, program environment,
module bindings and runner suites. The check of shipped runtime files
and `scripts/build-node-library.mts --check` passed as well.

`tests/issue-10373-node-startup-options.test.ts` exercises both loading
paths and the original Node modules without a checkout. It runs one
program against a statically linked library, a dynamically linked one
and a linear-memory build. Each imports only `env.__random_bits`. The
user script still gets a ReferenceError for the compiler call.
The fixture in `tests/issue-9319-node-program-environment.test.ts` uses
`fileURLToPath` so paths containing spaces work.

Of the 5,024 pinned files, 1,014 specify flags. The parser recognized
every argument in 400 files, some arguments in 306 and none in 308.
These counts measure metadata coverage only.

Across 36 flag combinations, both the complete CommonJS script and a
program using a shared library matched Node v24.24.0 on the argument list,
option values, process property descriptors and warning listener count
in all 72 comparisons in a JavaScript VM.

The runner's regression in `tests/issue-8549-node-tests-runner.test.ts`
checks both strict and sloppy functions, fills a byte array and throws
from an immediate. The exact error must reach the runner. Its throwaway
Git fixtures no longer request the developer's signature.

For the first Wasm comparison the test checkout also contained the
[Blob implementation](https://github.com/loopdive/js2/pull/10151) at
`457c9c5db7b2dd`. That implementation has since landed on main.
All 12 files in the initial comparison reached the missing global
`crypto` with startup options alone. With the Web Crypto globals, 12
of 15 unchanged tests passed. The other three identified missing
entropy, a missing global `TransformStream` and an actual child process
launch. The first two led to the changes above. The runner still
reports unsupported behavior and skipped checks.
