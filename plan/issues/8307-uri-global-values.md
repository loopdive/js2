---
id: 8307
title: "Expose URI and legacy escape functions as non-constructible realm values"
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

# Expose URI and legacy escape functions in the standalone realm

ES5 descriptor reads trap on missing global URI properties. ES2015
constructor probes cannot resolve the corresponding function values.

Append decodeURI, decodeURIComponent, encodeURI and encodeURIComponent to
the global function table from #8213. Include escape and unescape with
the Annex B legacy and normative-optional flags. These six rows account for
the file allowance. Each is a distinct non-constructible function of
length one. Reuse the live property and descriptor machinery. Calling
the codecs themselves still requires their own algorithms.

## Validation

Compare names, identities, prototypes, descriptors, alias replacement,
deletion and local shadowing with Node. Check the three ES5 descriptor
cases and all four ES2015 non-constructor probes on verified IR. Compare
against the same compiler with #8213 alone to exclude its earlier gains.
A local declaration of the same name elsewhere in the script can still
prevent the existing pristine-global proof for a bare global read.

The URI-only change adds three ES5 and four ES2015 verified IR passes in
394 matched files on 9b847c5af672 with #8298 applied to both sides. Adding
the Annex B rows then moves ES5 from 3/7 to 5/7 and ES2015 from 4/33 to
10/33 in a separate selection that includes the seven earlier gains.
No previously passing file was lost in either comparison.
