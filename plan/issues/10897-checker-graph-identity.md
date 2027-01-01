---
id: 10897
title: Compare full TypeScript checker builds only on identical resolved input
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
goal: npm-library-support
related: [10832]
---

## Problem

The build verifies a replayed ranking against its input graph. A separate
comparison could still accept two static builds that resolved an import
differently despite matching file counts, host, tool and emitted answer.

## Change

Record the worker fingerprint before field selection for every build. The
static control reuses its checkpoint digest. A ranked checkpoint continues
to include the applied profile. Require matching graph evidence before
starting Bun or the timed groups. Rebuild legacy manifests lacking evidence.

## Verification

The equal-length resolution change in benchmarks/typescript-check-emit/run.test.mjs
was accepted on 913ed6c94efa. It now fails before timing. Missing or malformed
evidence and mismatched training are rejected. Static and ranked candidates
with the same neutral graph remain comparable.

On 2027-01-01 the fixture ranking, static and ranked builds agreed on the
2,220-byte input. Two independent processes resolved the full TypeScript
5.9.3 workload to the same 30 files and 13,743,107 serialized bytes
(d61ec56149448f26f7b1dc1b6ff87371d46272a09c273726048b91acda001ab9).
These are input checks and do not establish throughput.

The separate tests/issue-10897.test.ts checks a guest-file change between
a static build and a ranked one with the same entry and byte count.
