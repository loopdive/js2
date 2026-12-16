---
id: 7972
title: "Run the Unicode case mappings behind the Prepared realm's String methods"
status: done
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
goal: ir-full-coverage
parent: 7914
related: [7354, 7661]
sprint: current
---

# Unicode case conversion on the Prepared path

On official main `a44078aba8fc`, the four ES5 String.prototype case-method directories contain 90 originals. Twenty pass, 44 fail in execution and 26 fail to compile. The execution failures include calls through the realm's built-in function objects. The independent Unicode 17 table correction is [PR 8039](https://github.com/loopdive/js2/pull/8039), commit `a79e3b62cc4d`.

## Implementation Plan

Extract the existing Unicode table initializers, search bodies and UTF-16 case conversion bodies from the direct code generator into the WasmGC runtime layer. Preserve the direct compiler's resource registration sequence and names. The Prepared backend will reserve the needed direction's tables and helpers only for programs that request them. Attach the four existing String method identities to the Prepared string algorithms, using their receiver coercion and return conventions. Keep arbitrary receiver lookup and overrides observable. The default locale uses Unicode default casing. Explicit locale data or validation outside the available Prepared implementation must retain a visible unsupported boundary.

Compare original test262 programs, Unicode expansions, supplementary letters, final sigma, lone surrogates, invalid receivers and methods called through a stored value. The protected JavaScript-host and direct outputs must match byte for byte. Measure affected editions separately.

## Result

The four methods dispatch through the actual String prototype property and the identity of the called function. The shared Wasm implementation handles UTF-16 ropes, supplementary pairs, lone surrogates, full case expansions and contextual Greek sigma. The native resource inventory requests only the case directions a program uses. The JavaScript host selects its original table set.

The locale methods implement the realm's default Unicode mapping. A primitive-receiver call with an explicit locale string, invalid tag or array-like locale list retains the original frontend refusal. A stored builtin or dynamic receiver already compiled to an unsupported body on the parent. There the implementation evaluates arguments, checks and converts the receiver, then checks the actual locale value. An explicit locale retains a named Wasm unsupported operation. Language-list getters, tag validation and locale-specific mappings belong to a future Intl implementation. A receiver conversion that throws before the locale check now propagates its JavaScript exception.

Sixteen original ES5 cases selected across the four method directories moved from 0/16 to 16/16 in the initial required-Prepared sample. Focused integration tests exercise the supported results against Node, an intentionally wrong result, method replacement, borrowed receivers, argument and exception order, locale absence and the two explicit-locale boundaries. The direct-emitter Unicode probe on the table parent and extracted source matched byte for byte for both GC-JavaScript (14,752 bytes) and standalone (14,200 bytes). Three unrelated Prepared programs also matched byte for byte, including one calling a different String method.
