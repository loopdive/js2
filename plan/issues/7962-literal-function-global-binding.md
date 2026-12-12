---
id: 7962
title: "Prove the global Function binding stable across receiver escapes"
status: done
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: implementation
goal: ir-full-coverage
related: [7363, 7487, 7706]
sprint: current
---

# Prove the global Function binding stable across receiver escapes

## Evidence

Main `90e6d1ed09b2` refused 89 official ES5 files because the global `Function` might have changed. The original harness calls `Function("return this;")()` at startup in 73 of them. The other 16 construct functions later. For example, `language/function-code/10.4.3-1-13-s.js` constructs a sloppy function with body `return typeof this;` from a strict Script. The receiver analysis recorded an escape even though this body only returns a string.

With the original test sources, a separate V8 observation saw all 89 files return normally in both clean and instrumented realms. The observer counted 386 reads of the global property and zero writes through the setter or the observed definition and deletion methods. Each realm retained the original value. These observations describe the corpus. Compiler admission still requires a proof over the closed program.

## Implementation

Every literal constructor site must first resolve to the ambient builtin under the existing declaration and assignment checks. When a sloppy receiver can escape, ask `mayWriteGlobalKey` whether any source can modify the global `Function` property. The input includes the virtual function and eval bodies. Their certified callees run source already present in the graph. Computed keys, reflective mutation and dynamic code that the analysis cannot account for keep the existing refusal. The direct eval admission rule keeps its previous receiver check.

A prototype used the initial Script evaluation order to admit additional sites. A client can call deferred `__module_init` again, so that ordering alone cannot establish the state of the global on every invocation. A separate prototype checked the live global callee on each invocation. A subsequent bare `Function` read could still see the initial intrinsic after replacement through a global alias. Both experiments were excluded from the compiler change.

## Verification

On `90e6d1ed09b2`, four of the 89 files went from compilation refusal to passing original-harness executions. They are `language/function-code/10.4.3-1-{13-s,13gs,15-s,15gs}.js`. Another 95 previously failing ES5 files were selected from the dynamic-Function diagnostic and adjacent receiver cases. Four of those went from runtime failure to pass, `language/function-code/10.4.3-1-{83-s,83gs,84-s,84gs}.js`. Each of the eight produced identical JS-host Wasm on both compilers with the bridge enabled and with the bridge disabled.

The failure corpus was complemented by 83 Function/eval controls stratified by edition, and 120 additional positive Script files with literal Function sites in the source. Of these 203, 102 initially passed and all 102 continued passing. One of the 83 independently selected files is the ES5 runtime gain `10.4.3-1-83gs.js` above. The other 202 retained their verdicts. Regression tests exercise actual replacement, deletion, getters, indirect writers, and a write inside a virtual function body.

After integration of the strict-Script eval change, the exact base `3c31701da1a5` and the candidate were both rerun on the union of 385 distinct original files. The same eight ES5 files passed. All 102 existing passes, 238 other compilation failures and 37 other runtime failures retained their verdicts. The 16 JS-host binaries remained byte-identical.
