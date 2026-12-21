---
id: 8307
title: "Expose the four global URI functions as non-constructible realm values"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8213]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
assignee: "ttraenkler/codex"
---

# Expose the URI functions in the standalone realm

ES5 descriptor reads trap on missing global URI properties. ES2015
constructor probes cannot resolve the corresponding function values.

Append decodeURI, decodeURIComponent, encodeURI and encodeURIComponent to
the global function table from #8213. The four catalog rows account for
the file allowance. Each is a distinct non-constructible function of
length one. Reuse the live property and descriptor machinery. Calling
the URI codecs themselves still requires their own algorithms.

## Validation

Compare names, identities, prototypes, descriptors, alias replacement,
deletion and local shadowing with Node. Check the three ES5 descriptor
cases and all four ES2015 non-constructor probes on verified IR. Compare
against the same compiler with #8213 alone to exclude its earlier gains.
A local declaration of the same name elsewhere in the script can still
prevent the existing pristine-global proof for a bare global read.
