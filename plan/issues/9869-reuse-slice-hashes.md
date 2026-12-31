---
id: 9869
title: "Reuse the hash of a substring used as a property key"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: runtime
language_feature: string
goal: performance
related: [9153, 9463, 9855]
---

# Reuse the hash of a substring used as a property key

The dynamic cookie benchmark checks a property and may create it using
the same string slice. On 611d14cef17fc eight pairs use 77 calls to the
hash helper. A call can read a retained hash or scan the key. Count each
before choosing the representation.

## Implementation Plan

Compare retaining hashes when making substring views in
src/runtime/wasmgc/values/string-substring-body.ts with the existing
first-write promotion in ordinary-set-absent-chain.ts. Use the existing
native string wrapper and keep the backing, offset and length shared.
Avoid duplicating the hash algorithm or the fallback for plain views.
Keep the direct compiler unchanged. Measure the cost of unused capacity
on string workloads before accepting a wider representation.

The first trial widened every view. Compare promoting only a direct
call result used multiple times as a key in dynamic-value-legalization.ts.
Reuse the check and string wrapper of ordinary-set-absent-chain.ts through
a row in native-descriptor-readers.ts and its matching declarations in
src/ir/runtime/ordinary-object-callables.ts and src/ir/runtime/contracts/manifest.ts.

Validate nonzero offsets, equal keys from distinct strings, Unicode
including unpaired surrogates, collisions, accessor effects and dictionary
growth against Node on both targets. Count actual hash computation and
measure the full package drivers with V8 and legacy controls.

## Selection and quality criteria

Count key operands in the existing use walk. A direct source call with
a dynamic result qualifies if its value is used at least twice and only
by computed reads and writes. This is a static use count. The accesses
can be conditional. The new operation makes room for a hash on plain
flat strings and leaves the first scan to an actual access. Strings with
space already and all other values pass through. Both reads and writes
still perform their own key conversion. Nothing about the receiver or
the value of a property is cached.

Share the existing promotion with the store miss path, which fills the
field immediately before testing absence. Reuse the instruction builders
of emit-idioms.ts. Require a single promotion at the producer in the
emitted code and none on a single use or a key with a non-key use. This
scope excludes a statically typed string result boxed separately at each
use. There is no package name check and no change to the string layout.

## Measurement method

Node 25.9.0, cookie 2.0.1, O4 with names, 2026-12-26. Compare the
dynamic eight-pair driver in perfCookie in scripts/generate-npm-compat-report.mjs
against 276125764b5d3. In the second workload replace a through h with
first_session_id, user_preferences, client_identifier, last_visited_page,
preferred_locale, region_selection, anonymous_device and secondary_session.
Update the first and last property checks to match. The package stays
unchanged. Both workloads construct a header, parse it and check both
values on every iteration.

Each target has four fresh processes, with rotating and reversed orders,
two copies of the reference, eight discarded batches and 32 measured
batches per process. Each batch checks its result against native Node
and checks a zero-iteration call separately. Use 18,000 iterations per
batch and 64 for the old direct compiler. Time uninstrumented modules.
For the paired saving use the median of the time ratios against the
mean of the two reference times within each batch.

## Results

Warm medians in ns per complete header. Each row has 128 paired
observations. The old direct backend uses the same driver in both rows
for a workload. It and native JS are timed again with each target.

| Names | Backend | Reference | Change | Paired time saved | Direct | V8 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| a to h | WasmGC | 983 | 960 | 2.61% | 3318 | 325 |
| a to h | Linear | 1102 | 1081 | 1.96% | 3299 | 321 |
| Longer | WasmGC | 1713 | 1341 | 22.14% | 4209 | 443 |
| Longer | Linear | 1994 | 1486 | 25.62% | 4294 | 449 |

All four process medians improved in each row. The wider alternative
that gave every slice room for a hash saved 2.84% and 4.28% on a to h.
It also widened every sliced cookie value, even when never used as a
key. The selected version avoids that cost. It adds 60 bytes on WasmGC
and 112 on Linear. Neither version reaches V8.

In separately instrumented copies of the measured modules, count each
entry to the ordinary object hash helper and each execution of its two
scan starts and two multiply sites. Over 1,000 checked iterations per
target and workload, calls per header fell from 77 to 37 and actual scans
from 64 to 8. The scans processed 64 then 8 UTF-16 units on a to h,
1,048 then 131 with the longer names. On the initial 611d14cef17fc trial
the selective change left Hono and Redux O4 bytes identical on both targets.

Setup costs in ms for a to h. Build and O4 are single samples.
Module construction, instantiation including initialization and the
first call with one header are medians of three fresh processes.
Empty calls in µs are medians from the warm batches, excluded from
the parse times. Native setup measures importing the driver and package.
For direct Wasm only total build time was available.

| Build | Bytes | Compile | O4 | Module | Init | First | Empty µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC reference | 73679 | 670 | 254 | 0.406 | 0.294 | 1.392 | 0.646 |
| WasmGC change | 73739 | 665 | 264 | 0.383 | 0.287 | 1.385 | 0.896 |
| Linear reference | 99686 | 428 | 223 | 0.284 | 0.050 | 1.210 | 0.709 |
| Linear change | 99798 | 436 | 227 | 0.291 | 0.052 | 1.229 | 0.875 |
| Direct | 122573 | 996 total | — | 0.514 | 0.207 | 2.198 | 0.896 |
| V8 | — | — | — | — | 0.844 | 0.085 | 0.125 |

For the longer workload the corresponding setup measurements were as follows.

| Build | Bytes | Compile | O4 | Module | Init | First | Empty µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC reference | 74142 | 672 | 258 | 0.417 | 0.296 | 1.403 | 0.666 |
| WasmGC change | 74202 | 672 | 272 | 0.418 | 0.288 | 1.379 | 1.042 |
| Linear reference | 100006 | 444 | 220 | 0.285 | 0.049 | 1.250 | 0.813 |
| Linear change | 100118 | 431 | 228 | 0.298 | 0.053 | 1.254 | 1.042 |
| Direct | 123036 | 992 total | — | 0.515 | 0.213 | 2.194 | 1.000 |
| V8 | — | — | — | — | 0.782 | 0.080 | 0.125 |

The direct and V8 empty-call columns use the WasmGC comparison group.
The separate 12-header check also covered malformed percent escapes,
empty values, duplicate keys, whitespace and Unicode on both backends.
