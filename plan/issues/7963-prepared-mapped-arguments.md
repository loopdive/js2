---
id: 7963
title: "Mapped arguments objects for sloppy Prepared function expressions"
status: done
completed: 2026-12-25
created: 2026-12-12
updated: 2026-12-25
priority: high
horizon: s
feasibility: hard
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7562, 7929]
---

# Mapped arguments for Prepared function expressions

A sloppy function with simple parameters can return its arguments object and closures over the corresponding binding. Ordinary indexed data properties must continue to reflect changes to the parameter after return, including through inherited reads. Successful deletion, conversion to an accessor, or setting writable to false detaches that index. Failed definitions and deletes keep the mapping.

Use a per-binding cell only in the Prepared Standalone WasmGC implementation. Keep the existing ordinary object and descriptor layouts for programs that do not request mapped arguments. Cover argument arity, duplicate names, different receivers, rehash, freeze, failed changes, and escaped closures. Record the results of executed original Test262 cases separately from focused controls.

## Implementation and verification

On 12 December 2026 the comparison used public main `3c31701da1a5`, Node 25.9.0, and Test262 `b363f29d3c43`. A source scan found 85 original files with newly supported function-expression shapes among 53,589 Test262 files. The normal official runner executed 80 of them and excluded five staging files. Main had 25 runtime failures and 55 compile errors. The candidate passed 23 and retained two unsupported for-of tails and 55 compile errors. All 23 passes reached the test with verified IR/WasmGC standalone execution. Twenty-one of the gains are in the official ES5 population. Four overlap the independent entry-deletion work in PR #8022. These are counts of individual files on the stated baseline.

The final comparison used the signed entry-deletion predecessor `908e3a98256d` (PR #8022), including main `fcce6b96ab43`. It retained that predecessor's direct ordinary representation after unconditional index deletion. Both compilers ran the same 87 original files, including five staging files and two more files selected by the directive-prologue change. Passes rose from 4 to 24. Seventeen additional passes belong to the official ES5 edition manifest, two are later non-staging arguments-object cases, and one is SpiderMonkey staging. The other five runtime failures and 58 compile errors kept the same verdict. Each pass has the expected harness source hash and a genuine standalone WasmGC execution report. All 77 focused and historical arguments checks passed.

For 154 primary and strict harness variants, the JS-environment compiler produced identical outputs on both arms: 106 byte-identical Wasm artifacts and 48 matching compile diagnostics. Typed source captures carry the private parameter cell through nested closures. The runtime keeps the data entry stable across hash table growth and breaks both private references when ordinary property validation accepts detachment. Objects and descriptors retain their existing layouts.

The focused suite additionally covers descriptor reflection, a receiver inheriting a mapped index, a missing rightmost duplicate formal, explicit undefined, hoisted var/function bindings, and freezing after a rehash. A compound right-hand side can detach the property after the old parameter value has been read. One assertion directly follows ECMA-262 §10.4.4.2 step 7.b: defining an explicit value and writable false on a nonconfigurable mapped index first sets the parameter, then disconnects it. Node 25.9.0 disagrees in this particular case.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 8025 (`2006d7d2e2`, 2026-12-12).
