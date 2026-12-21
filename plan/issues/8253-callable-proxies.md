---
id: 8253
title: "Dispatch callable and constructible proxies on the Prepared path"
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
related: [8039, 8158, 8166, 8171]
assignee: "ttraenkler/codex"
---

# Preserve call and construct behavior through proxy chains

A callable target stopped ProxyCreate before any trap could run. Resolve
callability and constructibility from the ultimate target without consulting
handlers. Keep the original proxy identity, this argument and newTarget for
the operation. Search for a trap only after checking capabilities and reading
Reflect arguments. Materialize a fresh argument array only for a callable trap.

Use the same trap walk as property access. Reject primitive construct results,
preserve abrupt completions, and use the original newTarget for the prototype
read when forwarding to a source constructor. Follow the target for both
typeof strings and comparisons.

## Verification

- 2026-12-21, f9677646b9054, standalone IR. The 53 ES2015 Proxy apply,
  Proxy construct and Reflect construct cases moved from 10 to 33 passes,
  including all ten previous Reflect passes.
- Compare against Node for nested traps, null forwarding, getter order,
  prototype access, argument conversion and non-constructible targets.

## Remaining cases

Cross-realm objects and revocation need separate support. A forwarded
construction that observes new.target still needs an invocation record that
separates the actual callee from the original newTarget. Keep refusing
unsupported built-in construction and handlers that are proxies.
