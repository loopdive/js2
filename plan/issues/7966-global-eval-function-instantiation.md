---
id: 7966
title: "Instantiate global eval functions before executing the eval body"
status: done
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
assignee: ttraenkler/codex-acorn
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
related: [7354, 7363]
sprint: current
---

# Instantiate global eval functions before executing the eval body

## Evidence

On `f40f3a1a793f`, the Prepared original-harness census refused all 32 ES5 files matching `annexB/language/eval-code/{direct,indirect}/global-*-eval-global-existing-fn-{no-init,update}.js`. They cover a block, two switch forms and five if forms. In the indirect switch case, the first assertion calls the outer function before either declaration in the source. When execution reaches the inner declaration, Annex B publishes the current block binding. The outer declaration at the end of the source does no further work.

## Implementation

Preserve direct function declarations at the top level of the certified sloppy eval source. At each live call, instantiate the last direct declaration of each name with the existing function-object emitter. Define it on the proven private global property, create the remaining eval variables, then run the body. The existing block declaration code instantiates its lexical function on block entry and publishes it at the declaration. Record top-level eval variables as eval property bindings in the startup plan, as for nested variables.

The closed-realm proof must establish that an affected property is absent or was created as a configurable, writable, enumerable data property by an earlier certified eval. Global lexical conflicts, changes to the global or its prototype chain, and externally installed descriptors keep the existing refusal. Source admission is limited to discarded global eval in the standalone Prepared WasmGC lane.

## Verification

Against the official ES5 ledger on `f40f3a1a793f`, the complete 469-file Annex B eval cohort moved from 195 to 227 passes. The 32 original compilation failures became passes. All 195 original passes, 218 other compilation failures and 24 runtime failures retained their verdicts. Four local timeouts under load passed individually in the one-worker rerun. The 32 named targets also passed in V8.

In a separate paired 49-file control sample across edition buckets, all 15 passes, 30 compilation failures and four runtime failures retained their verdicts. All 64 validated JS-host binaries from the 32 target files with the host bridge enabled and disabled matched the base by byte length and SHA-256. All 32 focused Vitest cases passed.

After integration with `2006d7d2e2e1`, both the unchanged base and candidate ran all 517 distinct files from the two cohorts using the original harness. Exactly the same 32 files moved from compilation failure to pass. All 209 existing passes, 248 other compilation failures and 28 runtime failures retained their verdicts. There were no timeouts. All 64 validated JS-host binaries again matched their paired base.

Introspection retains the existing shared function-object limits. An ordinary sloppy function and the same function created through eval both return `null` for `caller`. Both report the existing named unsupported operation for the function's own `arguments` property. A read of `toString` still needs the unavailable Function prototype method. The ordinary statically resolved read refuses during compilation and the dynamic eval binding reports the corresponding runtime abort.
