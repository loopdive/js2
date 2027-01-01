---
id: 10358
title: "Reduce the cost of building strings and making repeated DOM calls"
status: in-progress
created: 2026-12-28
updated: 2026-12-28
priority: high
feasibility: medium
task_type: performance
area: ir, runtime
goal: performance
sprint: Backlog
related: [9906, 9922, 10171]
---

## Problem

The December 28 benchmark page shows the four mock DOM workloads taking
57–107 times the time of JavaScript. The previous eight comparable runs
vary, with all four workloads faster on both targets than on December 26.
The warm Wasmtime string build and hash took 2031 µs on WasmGC and 1337 µs
on linear memory vs 401 µs in V8. The earlier series used a different
compiler and timing harness.

## Implementation Plan

Inspect the compiled code on f3c508b4d7ff10. The optimized Wasm for the
string program makes two substrings and three concatenations per turn.
Both V8 and Wasmtime already multiply the hash as an integer.

- In src/ir/passes and the Prepared function passes, reuse the existing
  string buffer operations for fixed-width appends when the loop proves
  the required capacity and the earlier values cannot be observed. Keep
  one proof for both backends. Preserve ordinary concatenation otherwise.
- Profile repeated calls through src/ir-option/page-library.ts. Reduce
  avoidable conversions and temporary allocations while retaining the
  shared request and reply handling. Preserve callbacks, byte writeback,
  exceptions, object identity, access checks and the numeric protocol.
- Compare the unchanged published programs on each backend. Verify their
  results and DOM effects and test the limits of each optimization. Keep
  the source programs, measurement rules and published data unchanged.
- Reuse the existing checked loop and its copy budget. Share the checks
  for empty strings, immutable concatenations and unary intrinsics with
  the string length and concatenation passes. Keep a single page stream
  writer for methods and calls that already converted their arguments.

## Changes

The checked copy of an increasing loop can fill a flat string directly
when the counter starts at zero and the only writes append one UTF-16
unit at a time to an initially empty string. Each indexed read must be
within a literal. Each old string value must feed just its own append.
The capacity check uses the native length limit divided by the number
of writes per turn. The loop runs ceil(n) times for positive bounds.
Unproven loops retain their original behavior. The new code uses the
same buffer operations on WasmGC and linear memory.

The page library looks up acknowledged strings in a dictionary without
a prototype. It tries packing primitive arguments before walking the
rest array. When the request needs the ordinary stream, it still runs
all conversions that can call user code before starting the request.
The host protocol, object identities and access checks are unchanged.

The existing string length tests exposed a separate regression on the
base revision. The compiler treated the frame's argument count as an
unbounded number. Checking that count duplicated the loop, taking the
builders to 349 or 435 values, beyond the 256-value limit for computing
only a length. The frame reader widens a signed i32 to f64. Recording
that range in value-ranges.ts avoids the extra loop copy and restores
the length optimization on both backends with the same size limit.

## Local measurements on 2026-12-28

Compared f3c508b4d7ff10 with this change in the same checkout using
Node 25.9.0. All numbers are local. The site uses a separate machine.

### String build and hash

The published string-hash.js at 20,000 turns compiled through Prepared
IR at O3. Nine processes per build and mode rotated order. Each used
the repository's Wasmtime 46.0.1 host, two warmup calls and seven timed
calls. Times in µs are medians of the process medians.

| Target | Warm before | Warm after | Fresh instance before | Fresh instance after |
| --- | ---: | ---: | ---: | ---: |
| WasmGC | 1,189.88 | 182.12 | 1,404.17 | 188.58 |
| Linear memory | 553.08 | 117.42 | 2,763.42 | 136.71 |

Warm V8 measured 716.12 µs, with individual process medians from 367
to 1,123 µs. Every Wasmtime call returned 862771296 at 20,000 turns.
Inputs 0, 1 and 100 also matched JS. The compiled loop now writes
three units per turn and reads two from the literal. WasmGC grew from
2,487 to 2,628 bytes. Linear memory shrank from 10,913 to 10,450.

### DOM

Used the four programs from benchmarks/suites/dom.ts at O4 with the
Node mock document from benchmarks/page.ts. Each of five processes
compared two live instances, alternating order for 18 warmup and 181
measured pairs. Each cell gives the median of the five within-process
median reductions in elapsed time, and the number of faster calls out
of 905 pairs. Individual timings varied with allocation and GC.

| Workload | WasmGC | Linear memory |
| --- | ---: | ---: |
| Create elements | 3.2% (568) | 5.1% (586) |
| Set attributes | 10.6% (564) | 8.4% (569) |
| Read attributes | 7.0% (626) | 7.0% (616) |
| Modify text | 2.7% (527) | 4.6% (537) |

WasmGC text updates were slower in one of the five processes. The gap
to direct JS remains large. The Wasm programs still cross the page
boundary for each operation, and the host retains the elements.
All eight modules shrank by 1,811 to 2,621 bytes.

In a separate check, captured every decoded request with PageHost.onRequest
over 70 runs per workload and backend. All 1,820,148 requests and return
values matched the baseline in order, including receivers above 65,535.

## Verification

The 805 Prepared comparison rows matched f3c508b4d7ff10, including
781 byte-identical binaries, 23 refusals and one duplicate-source error.
On the newer 697a70411e817f revision, which changed the page host,
both sets of ten benchmark binaries matched their counterparts from
the timed comparison. The decoded requests matched again.

All 123 targeted Test262 string cases and 13 cases involving the frame
argument count passed on standalone before and after the change on
f3c508b4d7ff10.
The 88 loop, argument and string tests passed with Prepared validation
enabled, including all six length checks that failed on the base.
Two unrelated OS demo tests in issue-10099-isolated-files.test.ts
failed when initializing the linked and joined modules. The same
failures reproduced with the unchanged compiler on f3c508b4d7ff10.

## Direct DOM imports and console output

The later measurements below use the compact page protocol above as the
control. The direct path follows the extern declarations and string imports
at `upstream/js-host-mode` (8705b0ba374aad). Run
`node scripts/generate-direct-dom.mjs --check` to check the bindings
against the installed TypeScript DOM declarations.

Use `directDom: true` only with explicit `pageAccess: "trusted"` and a full document
without a page request observer. The benchmark harness opts in. Other
programs keep the default page protocol. A direct module refuses a scoped
root or an observer at instantiation. For a scoped or monitored page,
compile with the default settings.

The compiler specializes one closed region with fresh elements and
literal arguments. It handles attribute writes, guarded attribute length,
textContent assignment and append, and a fresh child appended once or in
a simple counted loop. Other operations and escaped elements keep the
ordinary page library. Externref locals hold the elements and imported
globals in `string_constants` hold literals. The engine can bind
`wasm:js-string` length and concat. The JavaScript adapter also supplies
fallbacks. No native JS string representation is assumed in the rest of
the program.

### Paired mock DOM measurements

Node 25.9.0, three processes, 15 warmup and 60 measured calls per lane
and process. The order of JS, compact page and direct imports rotates.
The table reports the median of the three per-process ratios of median
times. A time ratio of 1.0 means parity with the JS baseline from the
suite. The mock measures host calls without browser layout and rendering.
The JS attribute baselines also use an array of elements.

| Workload | GC time / JS | Linear time / JS | GC speedup over compact page | Linear speedup over compact page |
| --- | ---: | ---: | ---: | ---: |
| Create and append | 1.30 | 1.28 | 28.7× | 26.4× |
| Set attributes | 1.13 | 1.29 | 32.3× | 39.6× |
| Read attributes | 1.34 | 1.62 | 24.1× | 25.4× |
| Modify text | 1.56 | 1.53 | 27.6× | 25.0× |

All eight optimized modules used direct imports. Attribute reads returned
1000. The direct DOM tests check the actual nodes, attribute values,
UTF-16 length, text, receiver identity, missing attributes and fallback.

### Constant numeric output

For the linear Playground with deferred init and names, the unoptimized
`function add(a,b){return a+b;} console.log(add(3,4));` went from 53,178
bytes (23,739 gzip) to 35,361 (10,754 gzip). Both runs printed 7.
The IR folds the string conversion after evaluating a constant number
and avoids the line accumulator for a single argument. Dynamic methods
and the native exception reader can still keep the realm alive.

## DOM import batching

For a fresh, unobserved receiver, the compiler now combines creation
with literal attribute writes (up to six), a text assignment, or a
guarded attribute read after zero or one write. Fresh children use a
create-and-append import. The generated bindings look up each method
on its receiver at the original point in the sequence. A throw stops
the operation immediately. A nullable attribute still crosses the
boundary once per element for the Wasm null check and UTF-16 length.

For a proven constant trip count and an entire loop body consisting
of identical write-only initializations, Wasm issues batches of 16
and an optional tail. Branches, dynamic bounds, and other intervening
work prevent this loop transformation. Replaying all eight optimized
modules with an instrumented document matched the JS source's full
sequence of receivers, arguments, writes, reads and return values.

| Workload | DOM operations per run | Old import calls | New import calls |
| --- | ---: | ---: | ---: |
| Create and append | 2,001 | 2,001 | 64 |
| Set attributes | 6,000 | 6,000 | 63 |
| Read attributes | 3,000 | 3,000 | 1,000 |
| Modify text | 2,000 | 2,000 | 63 |

### Paired elapsed times relative to JavaScript

Both builds use the prepared compiler at optimization level 4. The
control is the preceding direct-import implementation. Each cell is
the median of five fresh processes' ratios of median batch times.
Lower is better. Lanes rotate within each round. The suite timer
calibrates batches to 5 ms, with five warmup batches after calibration.
The earlier single-call table used a different sampling method.

Node 25.9.0 uses the suite mock, 100 warmup calls and 100 measured
batches per lane. The suite JS reference collects an array for the
two attribute tests. The additional JS control runs the same source
as the compiled version after TypeScript erasure, without this array.
Chromium headless uses that same-source control with a real document,
30 warmup calls and 50 measured batches. Elements remain detached,
so the browser comparison excludes layout and painting.

| Node mock with suite JS | GC previous | GC new | Linear previous | Linear new |
| --- | ---: | ---: | ---: | ---: |
| Create and append | 1.31× | 1.07× | 1.29× | 1.00× |
| Set attributes | 1.15× | 0.81× | 1.19× | 0.89× |
| Read attributes | 1.08× | 0.92× | 1.09× | 0.85× |
| Modify text | 1.46× | 1.03× | 1.35× | 1.14× |

| Node mock with identical source | GC previous | GC new | Linear previous | Linear new |
| --- | ---: | ---: | ---: | ---: |
| Create and append | 1.25× | 1.05× | 1.27× | 1.03× |
| Set attributes | 1.39× | 0.96× | 1.53× | 1.10× |
| Read attributes | 1.35× | 1.06× | 1.48× | 1.07× |
| Modify text | 1.42× | 1.02× | 1.32× | 1.08× |

| Chromium DOM with identical source | GC previous | GC new | Linear previous | Linear new |
| --- | ---: | ---: | ---: | ---: |
| Create and append | 1.25× | 0.97× | 1.06× | 1.19× |
| Set attributes | 1.00× | 0.93× | 1.00× | 0.92× |
| Read attributes | 1.03× | 0.94× | 0.76× | 0.98× |
| Modify text | 1.24× | 0.96× | 1.07× | 0.96× |

The mock's attribute array makes the suite ratio sensitive to the JS implementation. Treat small differences near 1.0 as parity. Browser attribute reads and mock text writes varied across processes. These numbers cover only the direct path and detached elements.

### Chromium control for the two variable cases

Linear create-and-append varied from 0.96× to 1.40× and the first browser
series also showed a slower median relative to the previous direct path
for linear attribute reads. To check for differences in calibration and
lane order, a second series ran the same binaries in five new processes.
Each round used a seeded shuffle of the five lanes and exactly 40 calls
per lane. Each process measured 80 rounds after 30 warmup calls and five
warmup rounds. Both series are retained in the results.

| Chromium DOM with identical source | GC previous | GC new | Linear previous | Linear new |
| --- | ---: | ---: | ---: | ---: |
| Create and append | 1.11× | 0.98× | 1.09× | 0.98× |
| Read attributes | 1.04× | 1.00× | 1.05× | 0.98× |

## Direct methods with optional synchronous batching

Both IR targets accept `directDom: true`. The JS embedder binds
`document.createElement` to the supplied document. For individual
operations it imports the document realm's Element and Node methods
and the native textContent getter/setter with an explicit receiver.
This mode assumes stable standard DOM APIs. Dynamic overrides, scoped
pages or page request observers should use the existing page protocol.
A synthetic document can use receiver dispatch for missing prototypes
and accessors. The Node mock exposes its method prototypes and stores
textContent as a field.

Set `domBatching: false` for exactly one import call per DOM operation,
including child creation and append. The default `domBatching: true`
also allows synchronous compound imports. Once inside JS these use
ordinary member calls in program order. No work is queued or deferred.
The only cross-iteration batches are complete, effect-only counted
loops with literal inputs. Guarded reads return immediately to Wasm.
Intervening dependent operations block fusion. Tests check synchronous
custom element reactions, a read between two writes, an exceptional
exit, the remainder of a 16-element block and early return.

### Measurements with equivalent source

Each cell is elapsed time divided by JavaScript time. Lower is faster.
All five lanes used the same TypeScript workload, with types erased
for JS. Each process shuffled lane order each round and used 30 warmup
calls, 5 warmup rounds and 61 measured rounds with 40 calls per lane.
Each call processes 1,000 elements. The tables report the median over
five fresh processes of each lane's median time divided by the JS median.
Compilation, instantiation, layout and painting are outside the timer.
Both backends use prepared IR and wasm-opt level 4. Chromium runs the
operations on real detached elements. Node 25.9.0 uses the suite mock.
All 16 optimized modules matched the JS operation trace and answer.
The unbatched browser modules were checked for bound function imports.

| Chromium DOM | GC single | GC batched | Linear single | Linear batched |
| --- | ---: | ---: | ---: | ---: |
| Create and append | 1.14× | 0.98× | 1.14× | 1.00× |
| Set attributes | 1.09× | 0.94× | 1.08× | 0.95× |
| Read attributes | 1.11× | 1.00× | 1.12× | 1.00× |
| Set text | 1.15× | 0.95× | 1.13× | 0.94× |

| Node mock | GC single | GC batched | Linear single | Linear batched |
| --- | ---: | ---: | ---: | ---: |
| Create and append | 1.43× | 1.06× | 1.46× | 1.04× |
| Set attributes | 1.86× | 1.10× | 1.96× | 1.04× |
| Read attributes | 1.95× | 1.23× | 2.16× | 1.25× |
| Set text | 1.56× | 1.14× | 1.49× | 1.10× |

Both modes issue the same DOM operations. The import counts for single
and batched modes are 2,001 and 64 for creation, 6,000 and 63 for attribute
writes, 3,000 and 1,000 for attribute reads, and 2,000 and 63 for text.
An exploratory build called bound JS functions again inside a batch.
Its Chromium ratios were 1.07× to 1.24× with batching. The implementation
keeps bound functions at the Wasm boundary and uses ordinary method
calls within a compound operation.

### Isolated method-call check

A separate experiment omitted Wasm entirely. It alternated the value
of one data attribute on one element. In three fresh Chromium processes
the median of process medians was about 45 ns for ordinary member calls
and 50 ns for calls through separately bound receiver functions. Each
median used 41 timed rounds of 40,000 writes. Node's V8 inlining trace
for the mock showed setAttribute inlined for ordinary calls and for one
stable bound function. Two different bound functions at the same call
site did not show that inlining. This is evidence for the mock only.
The Chromium timing alone does not establish a specific optimization.

## Synchronous dynamic DOM command buffer

Enable with `directDom: true, domCommandBuffer: true` and call
`host.setInstance(instance)` before running exports. The existing
`domBatching: false` disables the buffer as well. The command buffer is
opt-in because the paired measurements below show no general win.

Both targets can lower a closed region on a fresh element with conditional
setAttribute and textContent writes, literal alternatives and strings
constructed from a literal prefix and an ascending integer induction
variable. The compiler moves only pure choice tests. The supported tests
use a parameter's truth value or simple numeric expressions on the loop
index. The limits are 20 predicates and 60 candidate writes per element.
General runtime string arguments, escaping nodes, unsupported calls and
other unproven patterns keep the ordinary page protocol. Statically
known batches still use their specialized bindings.

The page service receives the predicate bits and an optional unsigned
index in an exact integer. The Wasm code emits only the selected commands.
Each record occupies three bytes, one opcode and two one-byte literal IDs.
The first command creates the current element. The remaining records set
an attribute or text, optionally appending the element's decimal index.
The header stores the initial index and the current write position. A
four-byte store may overlap the following slot by one byte. Its spare
byte never enters the decoder's range.

The decoder reads a DataView on the instance memory synchronously. A
string-constant import supplies the literal dictionary once. No shared
memory or worker is needed. The GC target adds a single Wasm memory
page. Linear reserves the prefix through byte 16415 before allocating
objects. The JS embedder must be trusted with the exported memory.
Reentrant calls have separate 256-byte frames, with a limit of 64.
A finally block restores the previous frame on both success and failure.
A grown memory gets a fresh view.

Only a complete closed counted loop with no dependent operations can
leave a packet open for the next iteration. Its final iteration always
flushes the tail. For an eligible guarded getAttribute the synchronous
flush returns the element before Wasm calls the reader. A throw stops
the decoder at the offending operation. The tests cover the order of
reads, restart after a throw, synchronous reentry, early return, and
a partial last packet with a nonzero initial index.

### Dynamic benchmark

The measurements use the same methodology as the five-process direct
DOM comparison above. Each call processes 1,000 detached elements.
All twelve optimized modules matched the JS operation trace and
result. JS, direct and buffered lanes use the same source. The direct
lane uses a separate host import to format indexed strings.

| Workload | Operations | Direct host calls | Buffer host calls |
| --- | ---: | ---: | ---: |
| Conditional writes | 3,334 | 3,334 | 77 |
| Indexed strings | 5,000 | 8,000 | 77 |
| Write then read | 3,500 | 4,000 | 2,000 |

The following tables show median elapsed time relative to JS.

| Chromium DOM | GC direct | GC buffer | Linear direct | Linear buffer |
| --- | ---: | ---: | ---: | ---: |
| Conditional writes | 1.07× | 1.02× | 1.06× | 1.14× |
| Indexed strings | 1.18× | 1.15× | 1.27× | 1.19× |
| Write then read | 1.30× | 1.26× | 1.26× | 1.34× |

| Node mock | GC direct | GC buffer | Linear direct | Linear buffer |
| --- | ---: | ---: | ---: | ---: |
| Conditional writes | 1.71× | 2.08× | 1.72× | 2.44× |
| Indexed strings | 2.20× | 2.30× | 2.31× | 2.16× |
| Write then read | 1.95× | 4.57× | 2.28× | 4.13× |

For the direct comparison below, divide buffer time by direct time
within each process before taking the median. These numbers can differ
from a quotient of the two independently aggregated JS ratios.

| Chromium | GC buffer / direct | Linear buffer / direct | GC faster runs | Linear faster runs |
| --- | ---: | ---: | ---: | ---: |
| Conditional writes | 1.000× | 0.984× | 2/5 | 3/5 |
| Indexed strings | 1.033× | 0.951× | 2/5 | 4/5 |
| Write then read | 1.085× | 1.160× | 2/5 | 2/5 |

The direct path remains the default for dynamic operations. The cost
of serialization, decoding and synchronous frame management can exceed
the savings in boundary calls, especially with immediate reads.

The measured loop bodies were as follows, with count initialized to
zero and each loop starting at zero. Each iteration first creates a
fresh div.

#### Conditional writes

```js
if (i & 1) el.setAttribute("class", "odd");
else el.setAttribute("class", "even");
if (i % 3 === 0) el.setAttribute("data-third", "yes");
el.textContent = i & 2 ? "active" : "inactive";
```

#### Indexed strings

```js
el.setAttribute("id", "item-" + i);
el.setAttribute("class", i & 1 ? "odd" : "even");
el.setAttribute("data-value", "v" + i);
el.textContent = "Row " + i;
```

#### Write then read

```js
if (i & 1) el.setAttribute("data-id", "i" + i);
el.textContent = i & 2 ? "selected" : "plain";
const value = el.getAttribute("data-id");
if (value !== null && value.length > 0) count++;
```

## JS host string ABI on both backends

Opt in with `jsStringBuiltins: true` or `--js-string-builtins`. The adapter
runs after lowering. Fixed scalar exports take and return strings as
`externref`, while dynamic values and nested strings use whole-string helpers.
Page messages keep numeric headers and handles and pass text separately via
`env.__page_text`. Direct DOM imports continue to use host strings. No host
reference enters the program heap. The linear adapter copies through a packed
WasmGC array, retaining at most 128 KiB for reuse. The default linear target
does not require that array. The native and WASI targets retain their ABI.

### Wrapped string round trip

Run `node --import tsx benchmarks/js-host-strings.mjs --roundtrip`.
The function returns its input with an exclamation mark appended. Times
include the wrapper and both copies. Each process alternates the order of the
two builds, warms up for 8 rounds and measures 31. Median of three process
medians in µs per call, Node v25.9.0, optimization level 3. Other work ran on
the machine during these tests, so absolute times varied substantially.

| UTF-16 units | GC default | GC JS strings | Linear default | Linear JS strings |
| ---: | ---: | ---: | ---: | ---: |
| 16 | 0.99 | 0.16 | 1.32 | 0.22 |
| 1,024 | 21.83 | 1.33 | 2.74 | 1.69 |
| 16,384 | 558.68 | 19.01 | 68.22 | 48.75 |

### Should the JS host provide Intl and RegExp?

Run `node --import tsx benchmarks/js-host-strings.mjs`. Node v25.9.0,
optimization level 3, 100 operations per call. Each of five processes rotates
the order, warms up for 8 rounds and measures 19. Times are medians of process
medians in ns per operation. Lower is faster. All receivers are reused.
Each compiled variant checks 100 individual results against JS before timing.
The timed loops check an aggregate result.

The page columns use a test double for one host method through the real page
protocol. The separate direct import probe uses a small hand-written Wasm
loop with host strings throughout. It omits conversion to the internal string
layout and estimates the best case for a future specialized import. Neither
probe changes which implementation the compiler selects for these APIs.

| Operation | JS | Direct probe | GC internal | GC page | Linear internal | Linear page |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RegExp.test, identifier | 13 | 18 | 23 | 1,514 | 30 | 1,470 |
| RegExp.test, email pattern | 38 | 57 | 34 | 1,102 | 31 | 1,007 |
| Intl.NumberFormat | 607 | 560 | 46,419 | 3,947 | 37,353 | 3,916 |
| Intl.DateTimeFormat, UTC | 1,017 | 764 | 15,346 | 3,585 | 15,045 | 3,465 |
| Intl.Collator | 132 | 140 | 54,656 | 2,006 | 51,777 | 1,942 |

Prefer an explicit JS host option for these Intl methods. Keep the receiver
in its own realm and reuse it across calls. Only select a direct import when
construction and method lookup preserve observable behavior. Keep the built-in
library available for reproducible locale data and hosts without JS. These
measurements use de-DE and exclude construction. Different ICU data, default
time zones and options can change results. The machine was under load, so
the short probe timings do not establish an advantage over JS.

Keep simple RegExp tests internal. The two literal patterns say little about
dynamic construction or more complex searches. Any future host path should
check lastIndex, custom exec, captures, callbacks and thrown errors separately.

## Direct Intl imports on JS hosts

Run `node --import tsx benchmarks/js-host-strings.mjs --intl`. The same
source is compiled at optimization level 3 with JS strings on both builds.
The switch is `directIntl`. Each direct module imports exactly one constructor
and one method from env. Real compiled loops include the UTF-16 transfers.
Each implementation is checked against JS for 100 inputs before timing.
Times exclude compilation, instantiation and construction. They are medians
of five process medians, with 8 warmup and 19 timed rounds on Node v25.9.0.
The locale is de-DE, date formatting uses UTC, and comparison alternates
two short German words against a third. The table counts only the optimized
Wasm file. Runtime JS and the engine's locale data are outside it.

| Method | Backend | JS ns/op | Internal ns/op | Direct ns/op | Internal bytes | Direct bytes | Internal gzip | Direct gzip |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| NumberFormat.format | WasmGC | 255 | 11,033 | 281 | 1,501,618 | 111,583 | 389,310 | 45,828 |
| NumberFormat.format | Linear | 255 | 9,987 | 281 | 1,919,605 | 176,150 | 519,740 | 61,032 |
| DateTimeFormat.format | WasmGC | 401 | 5,671 | 424 | 1,960,445 | 110,105 | 374,731 | 45,545 |
| DateTimeFormat.format | Linear | 401 | 5,183 | 422 | 2,113,631 | 174,057 | 488,730 | 60,567 |
| Collator.compare | WasmGC | 57 | 11,682 | 77 | 915,901 | 110,026 | 314,105 | 45,575 |
| Collator.compare | Linear | 57 | 11,358 | 83 | 1,442,955 | 173,389 | 400,496 | 60,471 |

The receiver stays private to each instance. Tests check two number formatters
with different options, dates, numeric collation, repeated calls, host errors,
unsupported uses and separate instances. For a program formatting 1234.5 in
de-DE, both WASI modules and the native compiler input matched the bytes of
the prior compiler (c923dc48c39b55) with the option omitted.
