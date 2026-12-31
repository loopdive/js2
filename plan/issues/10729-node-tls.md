---
id: 10729
title: "TLS for Node's tls and https"
status: done
completed: 2026-12-31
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
- `http2` loads Node's `tls` and `https` for its secure half. The binding under them is an optional one
  (`OPTIONAL_BINDINGS`), so that a program whose text names none of them holds no TLS.
- `HKDF` and the queue of bytes move from the places that had them for themselves (`crypto/derivations`, `http2-protocol/`).

## Limits

A program hears of each at the call, by an error that names what js2 does not provide.

- TLS 1.0 and 1.1, suites with CBC, with RSA or a finite field for the exchange: absent, as nobody should use them.
  `ciphers: "AES128-SHA"` ends with OpenSSL's "no cipher match".
- `pfx` (PKCS#12), `pskCallback`, `renegotiate()`, compression of certificates, engines.
- `enableTrace()` says nothing. No early data.
- OpenSSL offers X25519MLKEM768 first, js2 X25519.
- Bounds that OpenSSL has wider or not at all, as each step costs js2 more: 20 certificates between the own one and the
  root (100), 2^20 comparisons of names in a whole chain (for each pair of certificates), 32 messages after the
  handshake with no data between them. A key of RSA may have 16,384 bits, and over 3,072 bits an exponent of 64.
- One connection of `node:tls` in a command: its host opens the sockets (#9576).

## Acceptance

- `tests/issue-10729-node-tls.test.ts`: both sides against OpenSSL, and each byte changed that both send.
- `tests/issue-10729-tls-refusals.test.ts`: forged signatures, proofs, sessions and hellos; work without end.
- `tests/issue-10729-tls-wrap.test.ts`: what Node's files hear of the other side's certificates, on resumption too.
- `tests/issue-10729-certificate-chains.test.ts`: the same verdict as OpenSSL on each chain.
- `tests/issue-10729-node-tls-program.test.ts`: one program with both ends says the same in js2 and in Node.

## Result (2026-12-31)

- 241 of the 312 of Node's tests that name TLS pass, on this code run in Node, as before their compilation by js2. 226
  passed before the reviews. The others need child processes (about 23), Node's internal test binding, PKCS#12, PSK,
  renegotiation, TLS 1.0 or 1.1, or other suites.
- The program with both ends has 13.0 MB, takes js2 310 s to compile, and prints the same lines as Node.
- A program with `http2` that names no TLS holds 0.3 % more source text (1,319,901 of files as before, bindings 872,137 to
  878,800), one with `net` 0.1 %.
