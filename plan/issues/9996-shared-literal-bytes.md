---
id: 9996
title: "Share frozen byte instructions in native literal initializers"
status: done
created: 2026-12-27
sprint: current
priority: high
reasoning_effort: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [9662, 9967]
---

# Share frozen byte instructions in native literal initializers

The backend first builds a Wasm initializer for every string. Storing
texts later cannot prevent the peak during that first construction.
Share unpositioned i32 constants for the byte range across immutable
global initializers, preserving UTF-16 code units, UTF-8 bytes, lengths,
offsets and hash values. Bound storage independently of input length.
Attaching a source position must leave the shared instruction untouched.

Check lone surrogates, large literals and both encodings. Compare the
generated modules separately from the memory used during compilation.

The regression is in `tests/issue-9996-shared-literal-bytes.test.ts`.

## Verification

The type check and 118/118 tests passed on be71ba27777f with this change. Six independently emitted control modules were byte-identical across the change.

An isolated proxy based on Jest sources with 2.416 million code units used 175.85 MiB after sealing before and 80.76 MiB after. With only literals and unique identifiers, the reduction was 20.47 MiB. Short strings took longer in one group. These are isolated compiler measurements. No full package memory or speed claim.
