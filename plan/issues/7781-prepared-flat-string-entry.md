---
id: 7781
title: "Return existing flat strings from a small Prepared WasmGC helper"
status: done
sprint: current
created: 2026-12-04
updated: 2026-12-04
completed: 2026-12-04
area: runtime
goal: backend-agnostic-ir
priority: medium
horizon: s
assignee: ttraenkler/codex
---

## Implementation

Prepared WasmGC emits a local-free `__str_flatten` entry. A native flat string, including a hashed literal or a slice, returns by reference. For other representations the entry calls `__new_flat_string_if_needed`. This constructor decodes UTF-8, reuses a memoized rope result, or allocates and fills a flat buffer. Its name follows the existing Binaryen allocation-helper inlining policy. The direct compiler composes the same two branches into its original single function.

## Evidence

The permanent entry-shape and null, flat, slice and rope checks are in `tests/issue-3518-native-string-flatten-resources.test.ts`. Helper registration and effect counts are tested in `tests/issue-3518-native-resource-declarations.test.ts`.

A post-optimization WAT experiment on Acorn counted 1,335,550 flat hits per self-parse. Separating this entry reduced paired warm time by 4.12% on that experiment's module. Full-stack source timings are tracked in the Acorn integration.

On upstream revision `53b8df2169fa` plus this change, the four flatten, UTF-8 rope, resource-declaration and provider-census suites passed all 238 tests. These cover nonzero offsets, hashed identity, null rejection, mixed UTF-8 ropes and memoization. With the default Binaryen O4 configuration, the zero-import rope fixture retained the local-free entry and its separate constructor, and its mixed-window result matched before and after optimization. A neutral constructor name caused O4 to fold it back into the entry.

The direct compiler's four-target comparison reproduced all 36 binaries byte for byte and all 24 compile errors across 60 rows. The additional mixed-object access fixture fails during setup on the missing `toLocaleString` literal at both the base revision and the candidate (13 failures and 24 skipped on each).
