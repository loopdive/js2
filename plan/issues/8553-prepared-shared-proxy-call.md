---
id: 8553
title: "Prepared path: one shared function for the call of a proxy instead of a copy at every call"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8509
related: [7777, 8039, 8455, 8509, 8538]
---

# One shared function for the call of a proxy

Step 1 of 8509 (call through a value), on top of 8455.

## Problem

In a program that can hold a proxy, every call whose callee may be one (`f(x)`, `o.m(x)`) writes out §10.5.12: the walk to
the base target, the handler's `apply` lookup, the arguments array, the trap's call and the forwarded call. Everything
else such a call needs is one test and the dispatcher call.

One compile each, 2026-12-22, without and with the shared function, base `c462b26dc2`:

| Program | CPU | Bytes |
|---|---|---|
| `Proxy/length.js` (`propertyHelper.js`) | 20.0 → 18.7 s | 553,034 → 522,186 |
| `Proxy/apply/call-parameters.js` | 6.7 → 6.3 s | 258,665 → 246,121 |
| `Object/defineProperty/15.2.3.6-4-100.js` (no proxy) | no change | 330,520, same bytes |

The other two large expansions of a call are not this one and get their own issues: a detached call with a constant key
(`f(o, "x")`), which writes the held built-ins at its site, and the built-in rungs of a named method (`x.slice(a, b)`).

## Implementation Plan

**Structure.** One more family of shared functions, lifted by the mechanism of 7777 and 8455.

| Module | Change |
|---|---|
| `src/ir/program/dynamic-proxy-invocation.ts` | `proxyCall`: the arm of a site, a call of the helper symbol where the program shares functions, else `proxyInvoke` in place. `proxyCallFunction` writes the function's body with `proxyInvoke` |
| `src/ir/program/dynamic-value-legalization.ts`, `dynamic-prototype-methods.ts` | both call sites of `proxyInvoke` for a call (`f(x)` and `f.call(t, x)`) use `proxyCall` |
| `src/ir/program/shared-function.ts` | new: the type `SharedFunction`, out of `to-primitive-variants.ts`, which three families now use |
| `src/ir/objects/shared-functions.ts` | the families become a list |
| `LegalizationProgram.sharedToPrimitive` | becomes `sharesFunctions`: it gates every family |

- The selector is the operand count, nothing else.
- The site keeps the proxy test and, for every other callee, the dispatcher call.
- `Reflect.apply` and `new` keep `proxyInvoke` in place. `new` is step 2.
- An abort inside the function has one site id for all callers. The text stays.

### Acceptance criteria

- The proxy tests and a scoped test262 sample give the same verdicts as the base.
- A program that holds no proxy is byte-identical.
- No loop is more than 5 % slower; Acorn's self-parse is not slower.
- Code quality: one lifting mechanism, no copy of the algorithm, no selector but the operand count.
