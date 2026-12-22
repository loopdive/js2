---
id: 8538
title: "Compile time of the Prepared path: where the seconds go, and the cures in order"
status: in-progress
sprint: current
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir, backend
goal: ir-full-coverage
related: [7354, 7380, 8374, 8455, 8509]
---

# Compile time of the Prepared path

A test262 file has 30 s for its first compile and 10 s on a retry. 2,792 of the 6,632 Temporal files load
`test262/harness/temporalHelpers.js`, which alone takes over 75 s. This issue holds the measurement and lists the
children. Each cure is an issue and a PR of its own, and leaves the module bytes as they are.

## Benchmarks

2026-12-22, main `6609241946`, Node 22.24.0, 4 cores, fresh processes, self-checks off
(`JS2WASM_VALIDATE_PREPARED` unset), `target: "standalone"`, `prepared-program-required`. One run each.
"Instructions" counts IR instructions over both views of the program (the program and its runtime projection).

| Key | Program | CPU s | Module bytes | Instructions |
| --- | --- | --: | --: | --: |
| a | a short test262 file with `assert.js` and `sta.js` | 4.5 | 121,473 | 15,964 |
| a2 | the same with `propertyHelper.js` | 9.6 | 328,685 | 52,698 |
| b | the first 950 lines of Acorn | 14.6 | 539,983 | 74,984 |
| d | the Temporal library with PlainTime (`bcca5c4d89`) | 14.7 | 521,959 | 95,658 |
| a3 | `TypedArray/prototype/reverse/name.js` with its harness | 34.2 | 1,086,114 | 286,936 |
| e | the whole of Acorn | 52.7 | 1,745,960 | not counted |
| c | `temporalHelpers.js` with `assert.js` and `sta.js` | 76 to 87 | 2,102,674 | 702,416 |

d and c need PRs 8484 (`b9aad76f32`), 8478 (`4573084712`) and 8518 (`52d357d6d2`), so they ran on a throwaway merge of
main with these. c declares `var Temporal;` and has its BigInt literals rewritten, because the path refuses both.

## How the time grows

- About 2.5 s are fixed: loading the compiler, reading the library types.
- The rest is close to linear in the size of the IR: 85 to 135 µs of CPU per instruction once child 1 is in (b 160 µs,
  1 s of it cause 6). One walk over the
  IR is cheap (2 to 5 ms for 26,000 instructions). The cost is dozens of passes, several full copies and the garbage
  they leave.
- Not linear: the allocation registry restored at every closure descriptor (child 1, 9 s in c), and `runtimeCensus`
  (child 5, 1.9 s in e).
- Encoding the module is a small part. **The size of the IR decides**, so sharing code (issues 8455 and 8509) shortens
  the compile almost in proportion.

## Causes and cures

Seconds from one `--cpu-prof` run each, with everything a function calls included, so rows overlap.

| # | Cause | a | a2 | b | d | a3 | e | c | Cure | Expected gain in c (estimate) |
| --- | --- | --: | --: | --: | --: | --: | --: | --: | --- | --- |
| | whole run | 5.3 | 10.2 | 15.1 | 13.7 | 31.6 | 48.8 | 73.6 | | |
| 1 | object-access pack computed twice, allocation registry restored per use | 0.1 | 0.3 | 0.3 | 0.6 | 2.5 | 2.1 | 14.5 | one result per immutable input ([#8539](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8539-prepared-facts-once-per-program)) | done, see there |
| 1 | value types of a function walked per use and per pass | 0.1 | 0.5 | 0.3 | 0.2 | 1.7 | 1.3 | 5.6 | the same | done, see there |
| 2 | `prepareNativeEmission` plans the physical setup a second time | 0.1 | 0.5 | 0.4 | 0.4 | 2.0 | 2.7 | 5.4 | behind `JS2WASM_VALIDATE_PREPARED`, as #7380 decided for self-checks | 4 to 5 s |
| 2 | `assertPreparedIrProgram` | 0.3 | 0.5 | 0.6 | 0.7 | 2.2 | 3.3 | 4.1 | the same, for the calls that only repeat a proof | 3 to 4 s |
| 3 | full copies: capture, own, freeze, module data | 0.3 | 0.9 | 1.3 | 1.3 | 3.4 | 5.3 | 6.5 | no second copy where the producer already owns its data | 2 to 3 s |
| 4 | hygiene passes, runtime manifest, callable declarations | 0.3 | 0.8 | 1.4 | 1.3 | 3.7 | 5.5 | 8.3 | one collection of demands | 2 to 4 s |
| 5 | `runtimeCensus` | 0.1 | 0.2 | 0.4 | 0.2 | 0.3 | 1.9 | 0.7 | linear lookup tables | 0.5 s (e: 1.5 s) |
| 6 | `hostUnicodeClassRanges`, for a `\p{…}` pattern | 0 | 0 | 1.0 | 0 | 0 | 0.9 | 0 | precomputed ranges | 0 (b, e: 1 s) |
| | garbage collection, in all of the above | 0.5 | 1.2 | 1.7 | 1.8 | 5.3 | 7.4 | 13.7 | falls with 1 to 4 | |

## Is 8 s for the helper file reachable?

Not by cures in the compiler alone. After child 1 the file takes about 50 s of profile time. The estimates for 2 to 5 add
up to 12 to 17 s, which leaves about 35 s. At 700,000 instructions, 8 s would allow 8 µs per instruction, a tenth of
today. The file reaches 8 s only with a smaller IR (8455, 8509) or as part of a precompiled image (8374).

## Implementation Plan

Children in the order of the table, one PR each. Each states the module it changes, what it reuses and removes, and
shows equal module bytes on the proving programs. No cache without an owner and a lifetime: a fact that is kept goes
through `settledChecks` (`src/shared/contracts/settled-verdict.ts`).

- [ ] 1: #8539, facts of a prepared function and program once per immutable input
- [ ] 2: emission checks that repeat a proof
- [ ] 3: second full copies
- [ ] 4: demand collections and hygiene
- [ ] 5: `runtimeCensus`
- [ ] 6: Unicode class ranges
