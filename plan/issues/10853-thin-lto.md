---
id: 10853
title: "Trained native programs: small functions also go into the code of other units (ThinLTO)"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: performance
area: native
goal: performance
sprint: current
related: [10656, 10713, 10733]
assignee: "loopdive/claude-tsc"
layer-budget-allow-output:
  count: 8
  reason: "2027-01-01: seven lines ask whether LLVM's linker of the same release as clang is there, and one chooses the flags of the last pass. #10832 had already tidied the calls around it, so nothing in these two files is left to take out."
---

# Trained native programs: small functions also go into the code of other units (ThinLTO)

## Problem

A large program is translated in units of 64 MB, which clang compiles apart from each other. `program-units.ts` offers tiny helpers to every
unit (#10713), by their size alone. A function of the program that is called often from another unit is still called, although the training
run knows how often. In tsc 5.9.3 there are 12 units.

## Implementation Plan

- The last pass of `buildTrainedExecutable` compiles and links with `-flto=thin`. clang then writes LLVM code into the objects, and LLVM's
  linker chooses by the counters of the training run what goes into which unit. The pass with counters stays as it is.
- `acrossUnits` in `clang.ts` gives the flags. Only on Linux, and only if `ld.lld` of the same release as clang is there. Without it the
  build is as before.
- A caller that reads the objects (`onProfileObjects`) still gets machine code, without this step.

Acceptance: same answers, tsc faster, the build not much longer.

## Result

tsc 5.9.3, one pair of builds from the same LLVM text and the same counters, clang 18 on 4 cores, 2027-01-01, in turns:

| | before | ThinLTO | Node 25.9 |
| --- | ---: | ---: | ---: |
| 675 files, median of 5 | 1.35 s | 1.26 s | 1.77 s |
| very large types (js2's `src/wasm/model`), mean of 2 | 18.1 s | 17.4 s | 12.6 s |
| program | 181.0 MB | 181.5 MB | |

An earlier build that kept the unit with the data as machine code gave 1.46 → 1.29 s (median of 9) and 18.4 → 17.7 s. The last pass
takes 142 s to compile and 384 s to link, the linker 4.9 GB. Output, status and files of two projects are the same as Node's.
