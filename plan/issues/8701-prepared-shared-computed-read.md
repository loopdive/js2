---
id: 8701
title: "Prepared path: one shared function for the read of a computed key"
status: wont-fix
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
assignee: ttraenkler/session-e
parent: 8509
related: [7756, 7777, 8523, 8626]
---

# One shared function for the read of a computed key

Step 4 of #8509 (one shared function per dynamic operation). `o[k]` with an unknown receiver and an unknown key is
written out at every site: 1,071 lines of WAT in `function read(o, k) { return o[k]; }`. The idea was one function per
program, called by each such site.

**Closed: the gain is too small.** The condition was that the Temporal library gets at least 5 % smaller or 5 % faster to
compile, and that small programs do not grow. Neither holds.

## Implementation Plan

What the trial did. It was measured and not committed.

- `__member_read(receiver, key)`, lifted by the module of #7777 and #8455, with `computedMemberAccess` as its body.
- A site whose receiver may be anything calls it. Where the key is a number, an ordinary object's element and a string's
  code unit stay at the site, and the number is boxed only for the call.

**Quality criterion:** no second lifting mechanism and no copy of the algorithm.

**Correctness criterion:** no loop of #8509's table more than 5 % slower.

## Result

Measured 2026-12-23. The library is `src/stdlib/temporal` as one script of 3,543 lines, from the branch of #8594 at
bb465abf06, with one line that uses it; the trial is applied to the compiler of that branch. The four test262 files run on
#8626 at dcdf0d2bfa. The byte counts are exact. The CPU columns are
one compile each in a fresh process on a loaded machine: they show no gain, and no more than that.

| Program | Bytes now | Bytes shared | | CPU now | CPU shared |
|---|---:|---:|---:|---:|---:|
| Temporal library, 15 such sites | 874,732 | 851,194 | −2.7 % | 60.1 s | 58.7 s |
| `Object/defineProperty/15.2.3.6-4-100.js` | 263,292 | 254,272 | −3.4 % | 5.0 s | 5.2 s |
| `Temporal/PlainTime/length.js`, without the library | 263,741 | 254,721 | −3.4 % | 4.6 s | 4.8 s |
| `array/spread-obj-getter-init.js` | 171,893 | 173,602 | +1.0 % | 2.0 s | 2.9 s |
| `Array/prototype/slice/create-species.js` | 149,233 | 158,570 | +6.3 % | 4.0 s | 4.5 s |

- The library is almost all typed objects and named reads: 15 sites in 3,543 lines, and one shared function saves about
  1.6 KB for each.
- `create-species.js` has two such sites, both with a number key. The shared function also holds the arms for every other
  key, which those sites never needed.
- Loops, minimum of 31 runs, now and shared: array index 14.4 and 14.3 ms, string key 11.6 and 12.0, absent string key
  75.5 and 75.0, string index 6.6 and 6.8, `for`-`in` read 27.3 and 32.1 (medians 38.3 and 39.4), typed control 29.4 and
  30.5. The machine was under load.

A threshold (one shared function only from a number of sites on) would keep the small programs from growing. It would not
bring the library to 5 %.

## If it is taken up again

- An image (#8374) holds every kind of value, so each site is longer there. This was not measured.
- The read of a named property, the other half of step 4, was 4.7 % of the instructions in #8509's table, and #7756 already
  shares its general form. It cannot reach 5 % either. What is left there is to remove the second lifting mechanism of
  #7756, which is a cleanup and not a gain in size.
