// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** How keys and signatures name a hash function: by an identifier (RFC 8017, FIPS 180-4, FIPS 202). */
const { library } = requireBuiltin;
const { digestNamed } = library.internalBinding("crypto/digests");
const { identifier, nothing, sequence } = library.internalBinding("cryptography/der");

const NIST = "6086480165030402";
const IDENTIFIERS = Object.entries({
  md5: "2a864886f70d0205",
  ripemd160: "2b24030201",
  sha1: "2b0e03021a",
  sha256: `${NIST}01`,
  sha384: `${NIST}02`,
  sha512: `${NIST}03`,
  sha224: `${NIST}04`,
  "sha512-224": `${NIST}05`,
  "sha512-256": `${NIST}06`,
  "sha3-224": `${NIST}07`,
  "sha3-256": `${NIST}08`,
  "sha3-384": `${NIST}09`,
  "sha3-512": `${NIST}0a`,
});

/** The name that Node tells of a hash function that has several, and its identifier. */
const entryOf = ({ make }) => IDENTIFIERS.find(([name]) => digestNamed(name).make === make);

const isNamed = (digest) => entryOf(digest) !== undefined;
const digestName = (digest) => entryOf(digest)[0];
/** The name behind an identifier, or undefined. */
const nameOfIdentifier = (digits) => IDENTIFIERS.find(([, known]) => known === digits)?.[0];
/** What a document says for `digest`; some end without the word that nothing follows. */
const digestIdentifier = (digest, ending = [nothing()]) => sequence(identifier(entryOf(digest)[1]), ...ending);

module.exports = { digestIdentifier, digestName, isNamed, nameOfIdentifier };
