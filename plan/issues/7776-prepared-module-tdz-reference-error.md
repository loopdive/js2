---
id: 7776
title: "Throw ReferenceError for uninitialized module bindings on the Prepared path"
status: done
sprint: current
created: 2026-12-04
updated: 2026-12-04
completed: 2026-12-04
priority: high
task_type: implementation
---

# Module binding initialization on the Prepared path

Acorn's corpus driver keeps AST handles in a module-level `const slots`. The compiler used to replace twelve functions reading it with abort bodies because it could not throw the appropriate exception before initialization. Reuse the module binding's initialization flag and the realm's existing native Error constructor. The exception reaches a catch as an object with the ReferenceError prototype, including when source never names that constructor.

On base `53b8df2169fa` and this change, the same 116 official Test262 files ran through required standalone WasmGC IR on 2026-12-04. Passes rose from 13 to 16. The three gains cover named imports of uninitialized let and const bindings and a closure reading a global const before initialization. All thirteen existing passes held. Three more files compiled and failed during execution. This cohort is not a full-edition measurement.

On the main-based Acorn 8.16.0 integration build, all twelve driver functions compiled, leaving one abort body in Acorn's `stringToBigInt`. Both modules have zero imports. All 23 corpus inputs still stop in the parser's `strictDirective` on the call to `this.input.slice(start)`. At the baseline trap offset `0x214b04`, the method-call receiver is the input and the property key in Wasm global 1266 decodes to `slice`. The module grew from 5,397,335 to 5,425,704 bytes with the driver bodies present.
