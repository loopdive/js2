---
id: 10724
title: "Certificates in Node's crypto: X509Certificate"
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
related: [10709, 10718]
# 2026-12-31: a generated list of files; certificates are 8 new ones.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Certificates in Node's crypto: X509Certificate

`new X509Certificate(…)` ended with "not provided". TLS, and with it `node:https`, needs the same: it reads the certificate
of the other side, asks whether it is for the host, and who issued it.

## Implementation Plan

- Node's `lib/internal/crypto/x509.js` stays the original. Only the class that it takes from C++ is ours.
- `src/stdlib/certificates/`, plain TypeScript without Node, on `cryptography/der`:
  - `certificate` reads one (RFC 5280), `names` and `general-names` write whom it is for in the spelling of OpenSSL and Node,
    `object-names` has the names behind identifiers;
  - `matching` says whether it is for a host, a mailbox or an address (RFC 6125);
  - `extensions` reads what a certificate says beyond names and a key, each kind in one place and to its last byte;
  - `usage` says whether it belongs to an issuer, and whether one can have issued another.
- `scripts/node-lib/runtime/bindings/crypto/`: `certificates` is Node's class on these, `certificate-signatures` finds the
  scheme that a certificate names and leaves the check to `signatures`.
- The parts of `src/stdlib` may import from another folder there; until now only from their own.
- A program without certificates holds none of it: `OPTIONAL_BINDINGS` in `src/node-library/library-text.ts`.

- A test of Node's that computes the name of a fixture gets the folder that its literals name
  (`scripts/node-tests/given-files.mts`), so that the tests on certificates find them.

What gets simpler: `DerReader.exactly` and `all` take the place of loops and checks for the end in each reader, and integers,
flags, bits and identifiers are checked where they are read, for keys too. `DerReader` gives what any part holds, so that readers need no second parser; the bytes of an IPv6 address
are made in one place (`net/addresses`) for `node:dns` and certificates.

## Limits

- Signatures: RSA (PKCS#1, and PSS with one hash function), ECDSA, Ed25519, Ed448; MD5, SHA-1 and SHA-2. A certificate of
  another kind is read, but `verify` answers `false`, and `signatureAlgorithm` is undefined for a name that js2 does not know.
- `publicKey` has the limits of #10718: no DSA, nine named curves.
- Names in a subject that OpenSSL knows and js2 does not are written as numbers.
- A certificate whose other names cannot be read is for no host: `checkHost` throws. OpenSSL then asks the subject.
- A certificate is refused, where OpenSSL reads it and only fails to verify it, when it names two algorithms. A time with an
  offset is none; an identifier of more than 1,024 bytes is none.
- `createPublicKey` finds the key in a certificate by its place, without reading the rest: a program that only uses keys then
  holds no certificates.
- Critical extensions that js2 does not know are read and not told; who trusts a certificate must look for them.
- Two extensions of one kind are refused, as RFC 5280 demands; OpenSSL reads the certificate.
- `issuerCertificate` is undefined until there is TLS.
- A text with a wrong letter in its base64 is refused with "no start line" in place of "bad base64 decode".

## Acceptance criteria

- `tests/issue-10724-node-certificates.test.ts`: certificates made for the test, among them wrong ones, answer as in Node: what
  they tell, 24 patterns of hosts against 24 hosts with 7 sets of options, mailboxes, addresses, issuers; one WASI command
  prints what Node prints.
- What OpenSSL refuses is refused: the forged certificates of a review (issuers, uses, names, times, numbers) have fixed answers in the
  test. Of 10,752 certificates with one changed byte (2026-12-31), js2 read 20 that Node 24.22 refuses; each has a key that
  cannot be read.
- All certificates in Node's own test data tell the same as in Node.
- Code quality: no part of `src/stdlib/certificates` knows Node.
