// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The ways in which the key of a certificate signs a handshake (RFC 8446, 4.2.3), and what js2's keys sign so. */
const { library } = requireBuiltin;
const { STRENGTH_OF_CURVE, STRENGTH_OF_HASH } = library.internalBinding("crypto/certificate-trust");
const { digestNamed } = library.internalBinding("crypto/digests");
const { PADDING } = library.internalBinding("crypto/rsa-keys");
const { SALT, isSignature, signatureOf } = library.internalBinding("crypto/signatures");
const { rsaSize } = library.internalBinding("cryptography/rsa");
const { GROUPS } = library.internalBinding("tls-protocol/groups");
const { SCHEME, TLS13 } = library.internalBinding("tls-protocol/numbers");

/** `types` are those of the keys, `words` how else a program may name it, the first of them how it is shown. */
const scheme = (number, name, types, words, options) => ({
  number,
  name,
  types,
  words,
  strength: STRENGTH_OF_HASH[options.digest] ?? STRENGTH_OF_CURVE[name],
  ...options,
});
const curve = (number, name, digest, curveName) =>
  scheme(number, name, ["ec"], [`ECDSA+${digest.toUpperCase()}`], { digest, curve: curveName });
const rsa = (number, name, digest, types, prefixes, padding) =>
  scheme(number, name, types, prefixes.map((prefix) => `${prefix}+${digest.toUpperCase()}`), { digest, padding }); // prettier-ignore
const older = (number, name, digest) => rsa(number, name, digest, ["rsa"], ["RSA"], PADDING.pkcs1);

/** In the order of OpenSSL, the best first. */
const SCHEMES = [
  curve(SCHEME.ecdsaP256Sha256, "ecdsa_secp256r1_sha256", "sha256", "prime256v1"),
  curve(SCHEME.ecdsaP384Sha384, "ecdsa_secp384r1_sha384", "sha384", "secp384r1"),
  curve(SCHEME.ecdsaP521Sha512, "ecdsa_secp521r1_sha512", "sha512", "secp521r1"),
  scheme(SCHEME.ed25519, "ed25519", ["ed25519"], ["Ed25519+UNDEF"], {}),
  scheme(SCHEME.ed448, "ed448", ["ed448"], ["Ed448+UNDEF"], {}),
  rsa(SCHEME.rsaPssPssSha256, "rsa_pss_pss_sha256", "sha256", ["rsa-pss"], ["RSA-PSS"], PADDING.pss),
  rsa(SCHEME.rsaPssPssSha384, "rsa_pss_pss_sha384", "sha384", ["rsa-pss"], ["RSA-PSS"], PADDING.pss),
  rsa(SCHEME.rsaPssPssSha512, "rsa_pss_pss_sha512", "sha512", ["rsa-pss"], ["RSA-PSS"], PADDING.pss),
  rsa(SCHEME.rsaPssSha256, "rsa_pss_rsae_sha256", "sha256", ["rsa"], ["RSA-PSS", "PSS"], PADDING.pss),
  rsa(SCHEME.rsaPssSha384, "rsa_pss_rsae_sha384", "sha384", ["rsa"], ["RSA-PSS", "PSS"], PADDING.pss),
  rsa(SCHEME.rsaPssSha512, "rsa_pss_rsae_sha512", "sha512", ["rsa"], ["RSA-PSS", "PSS"], PADDING.pss),
  older(SCHEME.rsaPkcs1Sha256, "rsa_pkcs1_sha256", "sha256"),
  older(SCHEME.rsaPkcs1Sha384, "rsa_pkcs1_sha384", "sha384"),
  older(SCHEME.rsaPkcs1Sha512, "rsa_pkcs1_sha512", "sha512"),
  curve(SCHEME.ecdsaSha1, "ecdsa_sha1", "sha1"),
  older(SCHEME.rsaPkcs1Sha1, "rsa_pkcs1_sha1", "sha1"),
];
const schemeOf = (number) => SCHEMES.find((one) => one.number === number);

/** Whether a key can sign so. */
function fits({ types, digest, curve, padding }, pair, version) {
  if (!types.includes(pair.type)) return false;
  const { restrictions } = pair;
  if (restrictions && digestNamed(restrictions.hashAlgorithm) !== digestNamed(digest)) return false;
  if (padding === PADDING.pss) return rsaSize(pair.numbers) >= 2 * digestNamed(digest).make().size + 2;
  if (version !== TLS13) return true;
  // The newer version binds the hash to the curve, and leaves out what was weak.
  return digest === undefined || (padding === undefined && curve === pair.name);
}
const optionsOf = ({ padding }) => ({ padding, saltLength: SALT.hash });

/** What stands for this side: `shown` answers the certificates that it shows. */
const credentialOf = (pair, shown) => ({
  get chain() {
    return shown();
  },
  group: GROUPS.find(({ names }) => names.includes(pair.name))?.number,
  signer: pair.numbers === undefined ? "ecdsa" : "rsa",
  schemesIn: (version) => SCHEMES.filter((one) => fits(one, pair, version)).map(({ number }) => number),
  sign(number, bytes) {
    const used = schemeOf(number);
    return signatureOf(pair, used.digest && digestNamed(used.digest), optionsOf(used), bytes);
  },
});
/** Whether the owner of the key signed `bytes` so. */
function isSignedSo(pair, version, number, bytes, signature) {
  const used = schemeOf(number);
  if (used === undefined || !fits(used, pair, version)) return false;
  return isSignature(pair, used.digest && digestNamed(used.digest), optionsOf(used), bytes, signature);
}

module.exports = { SCHEMES, credentialOf, isSignedSo, schemeOf };
