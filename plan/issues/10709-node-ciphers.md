---
id: 10709
title: "Ciphers in Node's crypto: AES, ChaCha20-Poly1305 and Triple DES"
status: done
completed: 2026-12-31
assignee: ttraenkler/node-thread
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: m
feasibility: medium
task_type: feature
area: runtime
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9689, 8549, 10706]
# 2026-12-31: a generated list of files; the ciphers are twelve new ones.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Ciphers in Node's crypto: AES, ChaCha20-Poly1305 and Triple DES

`node:crypto` had hashes, random numbers and derived keys, but no cipher: `createCipheriv`, `createDecipheriv`,
`getCipherInfo` and `crypto.subtle.encrypt` ended with "not provided". Of Node's own tests 86 files name a cipher. TLS
stands on the same ones.

## Implementation Plan

- Node's `lib/internal/crypto/cipher.js`, `aes.js` and `chacha20_poly1305.js` stay the originals. Only what they call in
  C++ is ours.
- `src/stdlib/cryptography/`, plain TypeScript without Node: `aes`, `triple-des` (single blocks), `cipher-modes` (ECB, CBC,
  CTR, OFB, CFB, CFB8, and what cuts and fills a message), `gcm`, `ccm`, `ocb`, `chacha`, `key-wrap`; `blocks` and `sealed-stream` hold what
  several of them need.
  A mode takes any cipher of blocks, so Triple DES adds no mode of its own.
- `scripts/node-lib/runtime/bindings/crypto/`: `cipher-list` (names, numbers, lengths), `cipher-kinds` (how each begins),
  `cipher-messages` (what may be called when), `aes-variants` (WebCrypto's constants),
  `ciphers` (`CipherBase`), `cipher-jobs` (WebCrypto).
- A program that only hashes holds none of it but the list: `OPTIONAL_BINDINGS` in `src/node-library/library-text.ts`, which
  now takes several callers for one part.
- On the way: one function makes OpenSSL's errors, WebCrypto's failed work rejects with an `OperationError` as in Node, and
  a secret key as a JSON Web Key has its bytes (it was empty).

## Limits

- The tables of AES and Triple DES are looked up, as the comment in `aes.ts` says: who shares the processor's cache can
  learn from the time it takes. WebAssembly has no instruction for AES.
- Not there: SIV, XTS, CBC with stolen text (`-cts`), CFB1, Triple DES in OFB and CFB, and ciphers that OpenSSL has beside
  these, its names by number and Triple DES with two keys or for wrapping (`des-ede`, `des3-wrap`; Camellia, ARIA, SM4). They answer "Unknown cipher".
- Refused here where Node goes on: a tag of no bytes in OCB; ChaCha20-Poly1305 opened without a tag; data after the message
  in CCM and GCM, and a new message in CCM after one that failed.
- After an empty second `update` in CCM the tag is still that of the message; OpenSSL then answers another one.

## Acceptance criteria

- `tests/issue-10709-node-ciphers.test.ts`: every cipher against OpenSSL, forged tags, key wrap, and one WASI command whose
  output is Node's.
- Code quality: no part of `src/stdlib/cryptography` knows Node, and no mode is written twice.
