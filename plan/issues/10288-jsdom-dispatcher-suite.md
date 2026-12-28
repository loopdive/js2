---
id: 10288
title: Run the seven original jsdom resource dispatcher tests alongside VirtualConsole
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: testing
goal: npm-library-support
related: [4299, 10283, 10286]
---

## Scope

Keep the existing six VirtualConsole cases. Add the entire resources-dispatcher
file as a separate compilation from the same pinned upstream tree. Keep the
original asynchronous test bodies, helper functions, mock transport and strict
assertions. Redirect only the import of the implementation to the published
tarball. Both programs run under Node and in standalone Wasm.

The dispatcher requires a private Node filesystem and the larger compilation
budget. Limit those options to this program. Its child receives an 8 GiB heap
and a 900 second deadline. Other suites retain their worker settings. A failed
dispatcher must leave the console results visible.

## Dependencies and verification

Integrate the private path loader, UTF-16BE decoder, bounded JSON initializers
and Node main-thread bindings before enabling the expanded suite on main.
The isolated integration passed seven matching callbacks under Node 25.9.0
and standalone Wasm. Compilation took 356.431 seconds for 38,101,652 bytes.
Both lanes had the same test names and no unhandled rejections.

Run tests/dogfood/npm-small-upstream-suites.test.ts with
DOGFOOD_JSDOM_UPSTREAM_SUITE=1. It checks all 13 outcomes and retains the
inventory of 318 original registrations in 17 files. The 305 remaining
registrations and the full package entry are outside this test slice.
