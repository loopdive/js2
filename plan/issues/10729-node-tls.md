---
id: 10729
title: "TLS for Node's tls and https"
status: in-progress
assignee: ttraenkler/node-thread
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: l
feasibility: hard
task_type: feature
area: runtime
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10709, 10718, 10724]
# 2026-12-31: a generated list of files.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# TLS for Node's tls and https

`node:tls` and `node:https` load, and every connection ends with "not provided". 258 of Node's own tests use them.

## Implementation Plan

- Node's `lib/tls.js`, `lib/internal/tls/` and `lib/https.js` stay the originals. Only what they take from C++ is ours.
- `src/stdlib/tls-protocol/`, plain TypeScript without Node: TLS 1.3 (RFC 8446) and TLS 1.2 (RFC 5246), client and server.
  A `Connection` takes and gives bytes; how a handshake goes on is a generator for each side and version, so that the
  program can answer later.
- `src/stdlib/certificates/chain.ts`: whether a chain of certificates leads to one that is trusted.
- `scripts/node-lib/runtime/bindings/`: `tls/` holds the settings (`SecureContext`) and the stream (`TLSWrap`).
- `HKDF` and the queue of bytes move from the places that had them for themselves (`crypto/derivations`, `http2-protocol/`).
