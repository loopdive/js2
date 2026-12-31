// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The hash functions by the names that OpenSSL knows them by, and the bytes that a caller gives and gets. */
const { library } = requireBuiltin;
const { md5 } = library.internalBinding("cryptography/md5");
const { ripemd160 } = library.internalBinding("cryptography/ripemd160");
const { sha1 } = library.internalBinding("cryptography/sha1");
const { sha224, sha256 } = library.internalBinding("cryptography/sha256");
const { sha384, sha512, sha512Cut224, sha512Cut256 } = library.internalBinding("cryptography/sha512");
const { sha3, shake } = library.internalBinding("cryptography/keccak");
const { lacking } = library.internalBinding("crypto/bytes");

/** `getHashes()` lists the names; any case will do. */
const NAMES = [
  [md5, "RSA-MD5 md5 md5WithRSAEncryption ssl3-md5"],
  [ripemd160, "RSA-RIPEMD160 ripemd ripemd-160 ripemd160 ripemd160WithRSA rmd160"],
  [sha1, "RSA-SHA1 RSA-SHA1-2 sha-1 sha1 sha1WithRSAEncryption ssl3-sha1"],
  [sha224, "RSA-SHA224 sha-224 sha2-224 sha224 sha224WithRSAEncryption"],
  [sha256, "RSA-SHA256 sha-256 sha2-256 sha256 sha256WithRSAEncryption"],
  [sha384, "RSA-SHA384 sha-384 sha2-384 sha384 sha384WithRSAEncryption"],
  [sha512, "RSA-SHA512 sha-512 sha2-512 sha512 sha512WithRSAEncryption"],
  [sha512Cut224, "RSA-SHA512/224 sha-512/224 sha2-512/224 sha512-224 sha512-224WithRSAEncryption"],
  [sha512Cut256, "RSA-SHA512/256 sha-512/256 sha2-512/256 sha512-256 sha512-256WithRSAEncryption"],
  ...[224, 256, 384, 512].map((bits) => [
    sha3(bits / 8),
    `RSA-SHA3-${bits} id-rsassa-pkcs1-v1_5-with-sha3-${bits} sha3-${bits}`,
  ]),
];
/** Those that answer as many bytes as asked for. */
const EXTENDABLE = [
  [shake(16, 16), "shake-128 shake128"],
  [shake(32, 32), "shake-256 shake256"],
];
/** Those of OpenSSL that js2 lacks: the program hears so by their names. */
const LACKING = new Set(
  [
    "blake2b-512 blake2b512 blake2s-256 blake2s256 md5-sha1 sm3 rsa-sm3 sm3withrsaencryption sha256-192 sha2-256/192",
    "keccak-224 keccak-256 keccak-384 keccak-512",
  ].flatMap((names) => names.split(" ")),
);

const known = (list, isExtendable) =>
  list.flatMap(([make, names]) => names.split(" ").map((name) => [name, { make, isExtendable }]));
const all = [...known(NAMES, false), ...known(EXTENDABLE, true)];
/** `dss1` is a name of SHA-1 that the list leaves out. */
const byName = new Map(
  [...all, ...known([[sha1, "dss1"]], false)].map(([name, digest]) => [name.toLowerCase(), digest]),
);

/** Its `make` begins a hash. */
function digestNamed(name) {
  const lower = `${name}`.toLowerCase();
  return byName.get(lower) ?? (LACKING.has(lower) ? lacking(lower) : undefined);
}

/** For a derivation, a job or a code: a digest that Node's C++ refuses otherwise. */
function requireDigest(name) {
  const digest = digestNamed(name);
  if (digest === undefined) throw new (requireBuiltin("internal/errors").codes.ERR_CRYPTO_INVALID_DIGEST)(name);
  return digest;
}

module.exports = { hashNames: all.map(([name]) => name).sort(), digestNamed, requireDigest };
