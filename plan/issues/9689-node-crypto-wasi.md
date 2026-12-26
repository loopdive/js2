---
id: 9689
title: "Node's own `crypto` in a WASI command: hashes, codes, derived keys and random values"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9626, 9648]
related: [9351, 9387]
# Written by scripts/build-node-library.mts, a line or a few for each file of Node.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# #9689: Node's own `crypto` in a WASI command

## Problem

`import crypto from "node:crypto"` is refused. Of the 138 sampled tests of Node (run 10, 2026-12-26, commit
f416c16a19), 11 or 12 fail for this alone, and many npm packages take a hash or a random value of it.

## Implementation Plan

- **Node's files stay the originals**: `lib/crypto.js` and `lib/internal/crypto/*.js`. js2 answers what they ask of
  OpenSSL through `internalBinding("crypto")`, in `scripts/node-lib/runtime/bindings/crypto.js` with one part per concern
  in `bindings/crypto/`.
- **The hash functions are js2's own**, in TypeScript in `src/stdlib/cryptography/`: MD5, RIPEMD-160, SHA-1, SHA-2, SHA-3,
  SHAKE and HMAC, all behind one interface `Hasher`. `scripts/node-lib/stdlib-bindings.mts` makes bindings of them.
- **One implementation**: the global `crypto` of the web platform (#9351) had SHA-1, SHA-256 and HMAC of its own in
  `src/stdlib/web/digests.ts`. It takes the shared ones, and that file goes.
- **Random values** come from the host's generator (#9387). Without one, asking is an error, never a guessable value.
- Quality: no second copy of a hash function, no algorithm in a binding, one file per algorithm.

## Acceptance criteria

- Every hash function and its HMAC equals Node's for all lengths from 0 to 289 bytes and two long ones, in parts and after
  a copy.
- A program with hashes, codes, PBKDF2, HKDF, scrypt, secret keys, random values, primes, streams and `subtle` prints in a
  WASI command what it prints in Node, the errors included.

## Left open

- Ciphers (AES, ChaCha20), key pairs (RSA, EC, Ed25519), signatures, certificates, Diffie-Hellman and Argon2: the names
  are there and throw `js2 does not provide …`.
- The jobs run on the one thread there is: `pbkdf2` with a callback answers later, but holds the program meanwhile.
- `webcrypto` of the module is Node's, the global `crypto` is js2's: two objects, and a key of one is none to the other.
- `crypto.constants.defaultCipherList` is `undefined`: js2 has no TLS.
- `src/stdlib/web/crypto.ts` offers SHA-1 and SHA-256 only, although SHA-384 and SHA-512 now exist, to keep that library
  small.

## Result

Node's own 247 tests of `crypto` and WebCrypto, run on js2's cut library in Node (2026-12-26, not compiled): 65 pass. Of
the others most ask for key pairs, ciphers or certificates, and 50 fail in the plain Node here as well.

A program holds of `crypto` only what the functions ask for that it takes (`BY_MEMBER` in
`src/node-library/library-text.ts`), and Node's streams only where it uses a hash as one (`STREAM_WORDS`). The npm package
`uuid` takes `createHash`: its part of the library went from 683,720 to 360,025 characters, its compile time from more
than 180 s to about 115 s, on one machine. On main it is 18 s there, for a program whose `v5` stops with an error for want of
`createHash`. So its row in `scripts/npm-corpus/guard.jsonl` has a new time, and `v5` as a call that works.

## Review

A review with fresh context (2026-12-26) found four wrong answers, all fixed and in the tests: `exportKey` handed out the
memory that small buffers share, `generateKey` for HMAC answered the inner handle, `checkPrime` with few `checks` let
composites pass, and a safe prime of 4 or 5 bits was searched for ever. The random and the comparing function, which the
global `crypto` had as copies, are shared too.
