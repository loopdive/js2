---
id: 11097
title: Keep embedded training text out of library scans
status: done
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: high
task_type: performance
area: compiler
goal: performance
related: [11067, 10768, 10798]
assignee: ttraenkler/codex-astra-fixture-encoding
---

## Implementation Plan

Source examples embedded as data can contain library names and call
sites. A scan of the raw training bundle can therefore pull in extra
modules and change the numbered functions. Profile use must continue to
reject diagnostics about these changes.

Let an input manifest opt into Unicode escapes for the entire sample
text. Keep token boundaries, input digests, length checks and independent
expected results. Leave the measured command, compiler and default
spelling alone. Document the extra source bytes and the restrictions
around tagged templates and source inspection.

## Verification

Seven input tests passed. Across eight bundles, checked all 38 replacement
sites and reproduced the default training hashes. A small command with
`data.table(promises)` in a sample failed profile verification with 13
hash warnings. With escaping it passed. The measured linear module and
the plain executable were byte-identical across the two builds.

In a formatter bundle, 453 test examples previously introduced seven
extra modules and 5,837 hash warnings. Escaping the same examples grew
the training source from 865,083 to 2,089,890 bytes. The measured source
stayed at 855,473 bytes. The selected library matched exactly, as did all
9,840 GC function bodies. The linear module returned to 11,766 functions
from 12,072. Data offsets and the handling of the longer source still
differ between training and measurement.

The original command built successfully with the profile and without
diagnostics. Both answers were checked on every target. Fourteen rounds
on arm64 rotated and reversed the order of fresh processes. Median time
for the second call was 928 ms plain, 760 ms with the profile and 719 ms
with the same profile and ThinLTO. Each step reduced time in all 14
pairs. The latter comparison used the same LLVM inputs. Training and
build times are excluded. This measures a particular input and toolchain.
