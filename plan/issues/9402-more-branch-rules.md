---
id: 9402
title: "Branch hints without a profile: tests for null, flags and ranges, and jumps out of a block"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: performance
related: [8977, 9179]
assignee: "ttraenkler/claude"
---

# Branch hints without a profile: tests for null, flags and ranges, and jumps out of a block

## Evidence

Since #8977 a build for linear memory gets branch hints from a few rules about its
code. A trained profile still does much better: with the hints of #8977 Acorn takes
14.4 ms per parse, with trained hints 12.2 ms (25 December 2026, x64, Node 25.9.0,
Acorn with #9179, wasm-opt `-O4`; V8 takes 6.2 ms).

Every `if` and `br_if` of seven programs was counted in a run: Acorn and six
programs of Octane, all on linear memory at `-O4`. A branch is decided if one side
gets at least 90 % of the runs. The rules said nothing about 34 to 57 % of the
executed branches, although they are decided. Most of these are of a few kinds, and
a kind nearly always goes the same way:

| Test in front of the `if` | Usual answer | Acorn, sites right : wrong | Six others |
| --- | --- | ---: | ---: |
| `i32.eqz` | no | 1593 : 115 | 829 : 47 |
| `i64.eqz` | no | 542 : 19 | 736 : 29 |
| `i32.gt_u` with a constant | no | 176 : 4 | 253 : 1 |
| `i32.ne` with a constant | no | 79 : 26 | 92 : 30 |
| `i32.and` with a constant | no | 19 : 3 | 79 : 8 |
| `i32.le_u` with a constant | yes | 81 : 18 | 151 : 64 |
| `i32.load`, kept by a `local.tee` | yes | 27 : 7 | 31 : 2 |
| `i32.and` of two values | yes | 21 : 35 | 122 : 35 |
| any `br_if` that carries no value | no | 1743 : 111 | 664 : 35 |

`i32.and` of two values is wrong for most sites of Acorn, but those that run often go
the expected way: by runs it is right in six of the seven programs, raytrace is the
exception.

## Implementation Plan

**Target structure.** Only `src/emit/static-branch-hints.ts` changes: the table of
usual answers becomes two, one for a test against a constant and one for any other
test. The place in the code that hints a `br_if` answers for every one of them.

- The rule for the body of a loop no longer asks whether it holds the only call.
  Otherwise a test that usually says no would make the body of a loop rare.
- A `br_if` at the end of a loop goes round it and gets no hint.

**Acceptance criteria**

- One test row per rule, and rows for what gets no guess.
- No program gets clearly slower, among them small loops over numbers.
- Quality: no second walk over the code, `likelyArm` gets no longer.

## Result

Share of the executed branches that are decided and guessed right / decided and
guessed wrong / decided and not guessed, in percent:

| Program | before | after |
| --- | ---: | ---: |
| Acorn | 42 / 4 / 43 | 77 / 5 / 7 |
| richards | 35 / 7 / 52 | 83 / 8 / 4 |
| deltablue | 37 / 5 / 46 | 75 / 6 / 7 |
| raytrace | 44 / 5 / 35 | 65 / 6 / 12 |
| crypto | 45 / 8 / 46 | 79 / 7 / 13 |
| navier-stokes | 24 / 13 / 57 | 53 / 11 / 31 |
| splay | 52 / 9 / 34 | 76 / 8 / 11 |

Change of CPU time against the hints of #8977 on the same `-O4` module. Negative is
faster. Median of paired blocks, with a 95 % interval over the processes in square
brackets (14 pairs of processes, 12 for the small loops, 8 for the last row).
The box is shared, so single pairs differ by up to 20 %.

| Program | Change |
| --- | ---: |
| crypto | −4.7 % [−8.3 … 4.1] |
| Acorn | −3.8 % [−6.5 … −0.1] |
| richards | −3.3 % [−6.5 … −0.6] |
| raytrace | −2.8 % [−5.1 … 0.8] |
| navier-stokes | −1.8 % [−4.5 … 0.1] |
| splay | −1.3 % [−5.1 … 1.7] |
| deltablue | −0.6 % [−8.3 … 5.0] |
| `bench_string` | −2.7 % [−4.7 … 1.2] |
| numbers in arrays, `for … of` | −0.6 % [−8.1 … 2.8] |
| product of two matrices | 0.3 % [−4.3 … 2.9] |
| sieve of Eratosthenes | 2.4 % [−0.9 … 4.0] |
| `bench_array`, `bench_loop`, `bench_fib` | −1.2 %, −0.7 %, −0.8 % |

- The last row was timed with the rule below still in. It adds 9 or 10 hints to each
  of these modules.
- **Dropped: the unsigned comparison of two values.** `limit < address` is rare,
  `index < length` is not. With a rule that calls all of them rare the sieve took
  5.4 % longer [2.3 … 18.5]. All hints of its hot loop are right now.
- Not taken up: a test whose answer comes out of a block. `i32.le_u` goes both ways
  there, and leaving it out costs Acorn nothing that can be measured.
- Acorn's module grows by 2.3 % (46 KB), that of richards by 1.8 %. Compact builds
  still get no hints.
- What a trained profile knows beyond this is spread over some hundred branches of
  the program itself, with no kind that stands out.

## A large arm is not called rare

The merge queue dropped the pull request because a CI machine stopped while it
downloaded the code, so one more rule went in. With measured directions Acorn takes
11.5 ms per parse, with the rules above 13.0 ms. Dropping only the wrong guesses
already gives 11.6 ms, so silence is worth more than another guess.

Many of the wrong guesses sit in front of a large arm: the program asks for the
unusual case first and does its work there. A guard of the compiler has little to do in
the rare case. So the usual answer of a test and the only call no longer make an arm
rare that has more than 40 instructions. A trap and the body of a loop still do.

| Program | wrong, % of the executed branches | Change of CPU time |
| --- | ---: | ---: |
| Acorn | 7.9 → 5.9 | −2.7 % [−3.7 … −1.7] |
| crypto | 7.5 → 5.7 | −1.6 % [−3.0 … 0.5] |
| raytrace | 15.4 → 10.6 | −1.4 % [−2.8 … 0.3] |
| splay | 10.8 → 8.4 | −0.7 % [−6.3 … 2.3] |
| richards | 8.2 → 6.8 | 0.0 % [−0.7 … 0.7] |
| deltablue | 10.4 → 7.4 | 0.0 % [−1.5 … 1.2] |
| navier-stokes | 16.9 → 14.8 | 0.2 % [−0.8 … 0.6] |
| `bench_string` | | 1.4 % [−0.9 … 2.7] |

- Here a guess counts as wrong if the other side gets more than half of the runs. The
  table above leaves out branches that go both ways.
- Eight pairs of processes, ten for splay, twelve for `bench_string`, 25 December 2026. The same module timed
  against itself gives −0.0 to 0.8 %, splay 2.6 %.
- 80 instructions instead of 40 gives Acorn less, and raytrace got 1.7 % slower.
- `bench_string` pays for it: a first run with eight pairs said 3.9 % [1.5 … 6.2]. Its
  loop asks in every round whether its memory region is full, and the code behind that
  test is large and rare. Applying the limit to only one of the two rules keeps that
  hint, but then Acorn gains 1 % instead of 2 to 3 %.
- In the small loops over numbers the rule changes no function that runs often.
- Acorn's module gets 14 KB smaller, because there are 9 % fewer hints.
