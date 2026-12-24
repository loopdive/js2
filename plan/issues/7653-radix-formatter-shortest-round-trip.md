---
id: 7653
title: "Native `Number.prototype.toString(radix)` body: shortest round-trip digits for fractions, and integers above 2^53 − 1"
status: done
completed: 2026-12-24
sprint: current
created: 2026-11-28
updated: 2026-12-24
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
goal: core-semantics
depends_on: []
related: [7350, 8928]
---

# #7653 — the radix formatter: shortest round-trip digits, and integers above 2^53 − 1

## Result (2026-12-24)

- `TOSTRING_RADIX_SOURCE` is a port of V8's `DoubleToRadixCString`. A whole number up to 2^53 - 1 keeps its short path.
- Run as JavaScript, the source agrees with V8 (Node 22.24) on 600,230 value and radix pairs: random bit patterns,
  fractions, scaled integers and the edge values of this issue, in radix 2, 3, 7, 8, 11, 16, 29, 32, 35 and 36.
  The compiled function agrees on the rows of `tests/issue-7350-b3e-number-radix.test.ts`.
- The Prepared path's guard and the `__num_fmt_trap` kernel are gone.
- `String(integer)`, 200,000 calls, best of 8: 93 to 149 ns per call before, 109 to 122 ns after (six alternating runs).
- The JS-environment lane named below left main with #8057, so its byte change no longer needs an approval.

## Problem

`__sh_num_toString_radix` (`src/stdlib/number-format.ts`, `TOSTRING_RADIX_SOURCE`) is the native body of
`Number.prototype.toString(radix)` for a radix other than 10. It differs from the spec (§21.1.3.6, which leaves the
digit count implementation-approximated but must round-trip) and from V8 in two ways:

1. **Fractions in a radix that is not a power of two.** It prints up to 100 fractional digits
   (`digit = floor(frac · r)` until the remainder is exhausted). V8 prints the shortest digit string that reads back
   to the same double.
2. **Integers above 2^53 − 1.** It calls `__num_fmt_trap()` (an uncatchable trap) for any integer part above
   `MAX_SAFE_INTEGER`, where JavaScript returns digits.

Integers up to 2^53 − 1, ±0, NaN and ±Infinity agree with node in every radix.

In a power-of-2 radix r = 2^b, a fraction agrees **exactly when** its lowest set bit is at or above 2^(-100·b), so that
its exact expansion fits the 100-digit cap. This was measured on 446 fractions × 5 radices with 0 exceptions
(#7350 B3e, `.tmp/b3e-fmt3.mjs`). Every |x| ≥ 2^(52 − 100·b) satisfies it: 2^-48 for radix 2, 2^-148 for 4, 2^-248
for 8, 2^-348 for 16 and 2^-448 for 32. Below that, a fraction can disagree.

**Radix 2 disagrees from about 2^-48 (≈ 3.6e-15), not from about 1e-30.** For example, `1e-15`, `1e-16` and `1e-20`
give 102 characters, where node gives 103, 106 and 121. The output is silently wrong, not a trap.

**The body is shared.** It is registered in `src/frontend/builtins/prepare-number-format.ts` (the legacy standalone
lane), `src/backend/wasmgc/resources/native-number-format.ts` (the `radix-body` row) and
`src/ir/program/formatter-support.ts` (the Prepared path's support function). The legacy pipeline emits it through
`src/codegen/number-format-selfhost.ts`.

**Which lanes link it (measured 2026-11-28, `.tmp/b3e-lanes.mts`).** It was compiled for `web`, `node`, `standalone`
and `wasi` with `x.toString(16)` and with `String(x)`. All four targets link `__sh_num_toString_radix`, even for
`String(x)`: `number_toString` sends every safe integer through `radix-thunk`. No target imports a host
`number_toString*`; the JS environment uses the native body, not a host accelerator.

So any change to the body changes the bytes of **every module that formats a number, on every lane**:

- standalone and WASI: an intended output fix;
- the Prepared path: the support batch, and the sha256 pin in `prepare-number-format.ts` / `runtime-support.ts` moves
  with it;
- **the JS-host (gc) lane, web and node.**

By CLAUDE.md a JS-environment output change must be intended and named. The output it fixes is wrong, so it is not
preserved, but **the gc byte change needs the owner's OK** before this issue merges. A separate JS-lane copy of the
old body is not free (a second body to keep), so it is not proposed.

## Repros (2026-11-28, main `330caff2a8`)

The left column is node, the right is the body's algorithm. It was transcribed from `TOSTRING_RADIX_SOURCE` into
plain JS (#7350 B3e's `.tmp/b3e-fmt.mjs`) and was not compiled. Over 748 value × radix pairs, 430 agree.

| expression | node | the body |
| --- | --- | --- |
| `(0.1).toString(3)` | `"0.0022002200220022002200220022002201"` | 100 digits, `"0.00220022…0220100002100210000110101…"` |
| `(0.5).toString(3)` | `"0.1111111111111111111111111111111112"` | 100 digits of `1` |
| `(123.456).toString(7)` | `"234.312256641535441"` | 100 fractional digits |
| `(Math.PI).toString(36)` | `"3.53i5ab8p5f"` | `"3.53i5ab8p5fc5vayqter60f6r"` |
| `(1e21).toString(16)` | `"3635c9adc5dea00000"` | trap |
| `(2 ** 53).toString(2)` | `"1" + "0".repeat(53)` | trap |

On the Prepared path, #7350 B3e guards every call of the body (its plan, "The guard", after PRV-B3e). It aborts by
name exactly when

```text
isFinite(x) && ( |x| > 2^53 − 1
               || (x ≠ floor(x) && !(radix ∈ {2, 4, 8, 16, 32} && |x| ≥ 2^(52 − 100·log2 radix))) )
```

Over 14,484 (value, radix) pairs (`.tmp/b3e-fmt2.mjs`), 0 pairs pass that guard and differ from node. So on that
path both defects are named aborts, not wrong values or traps, until this issue lands and the guard goes. The legacy
lanes have no such guard, and answer wrongly or trap today.

## Direction (to plan)

- Port V8's `DoubleToRadixCString` (shortest digits: generate while the delta to the neighbouring doubles allows,
  then round) into the same TS-source body, so both lanes keep one implementation.
- Integers above 2^53 − 1: the exact binary value's digits (V8 does this with a bignum-free exponent loop for a
  power-of-two radix and a division loop otherwise).
- Acceptance:
  - Agreement with node on every pair of #7350 B3e's 14,484-pair table (`.tmp/b3e-fmt2.mjs`), run as compiled code on
    standalone. Explicitly, these rows:

    | value | radices |
    | --- | --- |
    | `1e-15`, `1e-16`, `1e-20`, `5e-324`, `1.5e-300` | 2 |
    | `2**-48` … `2**-60` (each exact, ×(1 + 2^-52) and ×1.1) | 2 |
    | `2**-149 * 1.1`, `2**-349 * 1.1` | 4, 16 |
    | `0.1`, `0.5`, `1/3`, `Math.PI`, `123.456` | 3, 7, 36 |
    | `2**53`, `2**53 + 2`, `1e21`, `1.7976931348623157e308` | 2, 16, 36 |

  - The test262 `Number/prototype/toString` rows on every lane.
  - The B3e guard is removed in the same change, and its abort rows become agreement rows.
  - The gc (web/node) byte change is listed and has the owner's OK. No other lane change goes unnamed.
