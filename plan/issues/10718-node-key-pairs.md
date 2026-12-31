---
id: 10718
title: "Key pairs and signatures in Node's crypto: RSA, elliptic curves, Ed25519, X25519"
status: done
completed: 2026-12-31
assignee: ttraenkler/node-thread
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: l
feasibility: medium
task_type: feature
area: runtime
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [9689, 10706, 10709]
# 2026-12-31: a generated list of files; key pairs are 25 new ones.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Key pairs and signatures in Node's crypto: RSA, elliptic curves, Ed25519, X25519

`node:crypto` had no key pair: `generateKeyPair`, `createPrivateKey`, `sign`, `verify`, `createECDH`, `diffieHellman`,
`publicEncrypt` and their relatives in `crypto.subtle` ended with "not provided". Of 142 of Node's tests that were
measured on 2026-12-31 (sample of 150, commit 3108cd37c3), about 15 fail for keys, signatures or the TLS that stands on
them.

## Implementation Plan

- Node's `lib/internal/crypto/keys.js`, `keygen.js`, `sig.js`, `diffiehellman.js`, `rsa.js`, `ec.js` and `cfrg.js` stay the
  originals. Only what they call in C++ is ours.
- `src/stdlib/cryptography/`, plain TypeScript without Node:
  - numbers: `modulus` (Montgomery's arithmetic on parts of 22 bits in floats, since js2's `BigInt` is 20 to 30 times slower
    than V8's), `primes`
    (moved out of the binding, on that arithmetic), `number-bytes`;
  - curves: `group` (one ladder for both forms), `weierstrass` with `named-curves` and `ecdsa`, `edwards` (Ed25519, Ed448),
    `key-exchange` (X25519, X448);
  - RSA: `rsa`, `rsa-padding` (PKCS#1, OAEP, PSS);
  - documents: `der`, `pem`, `pbkdf2` (moved out of the binding, which had the only copy).
- `scripts/node-lib/runtime/bindings/crypto/`: a key is an `RsaKey`, `CurveKey` or `RawKey` with the same members, so
  `key-documents` (PEM, DER, JWK, raw), `signatures` and `key-pair-jobs` do not ask for the kind again. `locked-keys` holds
  the forms with a passphrase, `key-agreement` ECDH, `rsa-ciphers` `publicEncrypt` and its three relatives.
- A program without key pairs holds none of it: `OPTIONAL_BINDINGS` in `src/node-library/library-text.ts`.

## Limits

- **Time tells of the secret.** Tables are looked up by digits of the secret number, and RSA is not blinded.
- Not there, and says so: DSA, the groups of Diffie-Hellman (`createDiffieHellman`), ML-DSA, SLH-DSA, ML-KEM and other
  encapsulation, X.509 certificates, `RSA_X931_PADDING`, keys behind a URL.
- Nine named curves (P-192 to P-521, secp256k1, three of Brainpool); OpenSSL has 82.
- A PKCS#8 document is locked with AES (ECB, CBC, OFB, CFB) or Triple DES in CBC.
- RSA with more than two primes is not read, nor a document in BER with open lengths.
- A curve that is written with its numbers instead of its name is written without its seed; `prime256v1` then differs from
  OpenSSL's bytes, but is read by it.
- `publicEncrypt` says more clearly than OpenSSL what does not fit where there is no padding.
- A PKCS#8 document whose secret number is 0 or not below the order of the curve is refused; Node reads it. One without the
  point is written with it.
- Checks of the newest Node on `SharedArrayBuffer` and detached memory are missing.
- Speed: a power with a modulus and an exponent of 2,048 bits takes 0.75 s, in V8 0.05 s (measured 2026-12-31 on the cloud
  box). A private key works with its two primes, which should be about four times faster (estimate).

## Acceptance criteria

- `tests/issue-10718-node-key-pairs.test.ts`: documents, locked keys, details, signatures both ways, RSA's hiding and
  agreed secrets for 17 kinds of key against OpenSSL, what is refused, and one WASI command whose output is Node's.
- Code quality: no part of `src/stdlib/cryptography` knows Node, and no arithmetic is written twice.
