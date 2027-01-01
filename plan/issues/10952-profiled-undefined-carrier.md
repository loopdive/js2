---
id: 10952
title: Reuse the Prepared singleton proof in profiled truth tests
status: in-review
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
feasibility: easy
task_type: performance
goal: performance
area: ir
related: [10669, 10905]
---

## Problem

The general Prepared ToBoolean helper already knows that the program's
AnyValue carrier holds only the undefined singleton. Its profiled copy
still casts and reads the tag on a hit. Samples alone cannot justify
removing that load in a general carrier. The mixed training fixtures on
7455e1737031 also no longer reach the ordinary arm for an empty literal.

## Implementation Plan

Share the Prepared layout declaration between the helper and the
registration of its profile sites. Derive the constant only from that
declaration. Keep the receiver test, all miss paths, HTMLDDA exclusion
and single evaluation. Use one budget selection for the two existing
site limits. Exercise ordinary objects deliberately, plus an unmodified
literal with an undefined-only training set and unseen objects at use.

## Verification

Three profiling assertions failed before the change, including 0 of
16 expected ordinary hits. With the ordinary-instance fixture exactly
16 ordinary and 16 undefined samples reach the same site. The general
carrier test still requires a tag read. Both shared targets also run
unseen values, including null, false, a number and strings.

For the same mixed source and profile under Node 25.9.0, untrained
output matched byte for byte. Trained WasmGC shrank from 63,228 to
63,218 bytes and linear from 83,632 to 83,625. Native size remained
157,728 bytes with LLVM 22.1.8 on Apple M4. Across 24 rotating groups
of 131,072 calls per executable, median retired instructions went from
17,176,430 to 16,979,806 vs the old profiled path. This isolated test
does not measure whole TypeScript speed. Its normal LLVM build uses
field order training separately and does not request these guards.
