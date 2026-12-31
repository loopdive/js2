// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Certificates (`src/crypto/crypto_x509.cc`): the class below Node's `X509Certificate`. */
const { library } = requireBuiltin;
const { readCertificate, timeText } = library.internalBinding("certificates/certificate");
const { ACCESS, ALTERNATIVE_NAMES, furtherUses } = library.internalBinding("certificates/extensions");
const { accessText, alternativeNames } = library.internalBinding("certificates/general-names");
const { hasAddress, matchingHost, matchingMailbox } = library.internalBinding("certificates/matching");
const { linesOf, objectOf } = library.internalBinding("certificates/names");
const { signatureName } = library.internalBinding("certificates/object-names");
const { canHaveIssued, isIssuer } = library.internalBinding("certificates/usage");
const { bytesOf, failure, opensslFailure } = library.internalBinding("crypto/bytes");
const { digestNamed } = library.internalBinding("crypto/digests");
const { fitsAlgorithm, isSignedBy } = library.internalBinding("crypto/certificate-signatures");
const { readKey } = library.internalBinding("crypto/key-documents");
const { kKeyEncodingSPKI, kKeyFormatDER, kKeyTypePublic } = library.internalBinding("crypto/key-encodings");
const { base64Of, fromBase64 } = library.internalBinding("crypto/key-texts");
const { KeyObjectHandle } = library.internalBinding("crypto/keys");
const { bitsOf } = library.internalBinding("cryptography/number-bytes");
const { hashOf } = library.internalBinding("cryptography/hmac");
const { readPem, readPems, writePem } = library.internalBinding("cryptography/pem");
const { bytesOfIPv6, isIPv4 } = library.internalBinding("net/addresses");

const LABELS = ["CERTIFICATE", "X509 CERTIFICATE", "TRUSTED CERTIFICATE"];
const isLabel = (label) => LABELS.includes(label);
/** The names that NIST has for curves. */
const NIST = {
  prime192v1: "P-192",
  secp224r1: "P-224",
  prime256v1: "P-256",
  secp384r1: "P-384",
  secp521r1: "P-521",
};

const copyOf = (bytes) => requireBuiltin("buffer").Buffer.from(bytes);

/** What `read` answers, or undefined where a part of the certificate cannot be read. */
function readable(read) {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** In a text, nothing may follow the certificate. */
function readWhole(bytes) {
  const certificate = readCertificate(bytes);
  return certificate.bytes.length === bytes.length ? certificate : undefined;
}
/** The certificate in a text or a document. */
function parsed(view) {
  const bytes = new Uint8Array(bytesOf(view));
  const text = readPem(base64Of(bytes, "latin1"), isLabel);
  const certificate =
    (text && readable(() => readWhole(fromBase64(text.base64)))) ?? readable(() => readCertificate(bytes));
  if (certificate === undefined) throw opensslFailure("0480006C", "PEM routines", "no start line", "PEM_");
  return certificate;
}

/** All certificates in a text, up to the first that cannot be read; `refuse` may throw at that. */
function certificatesIn(view, refuse) {
  const certificates = [];
  for (const { base64 } of readPems(base64Of(new Uint8Array(bytesOf(view)), "latin1"), isLabel)) {
    const certificate = readable(() => readWhole(fromBase64(base64)));
    if (certificate === undefined) {
      refuse?.();
      break;
    }
    certificates.push(certificate);
  }
  return certificates;
}

const publicKeyOf = (certificate) => readKey([certificate.key, kKeyFormatDER, kKeyEncodingSPKI], false);

function fingerprint(certificate, name) {
  const digits = base64Of(hashOf(digestNamed(name).make, certificate.bytes), "hex");
  return digits.toUpperCase().match(/../g).join(":");
}

/** The other names of whom the certificate is for: undefined without any, null where they cannot be read. */
const otherNames = ({ extensions }) =>
  extensions.has(ALTERNATIVE_NAMES) ? (alternativeNames(extensions.get(ALTERNATIVE_NAMES)) ?? null) : undefined;
const accessOf = ({ extensions }) => (extensions.has(ACCESS) ? accessText(extensions.get(ACCESS)) : undefined);
const usesOf = (certificate) => readable(() => furtherUses(certificate));
const mayIssue = (certificate) => readable(() => isIssuer(certificate)) === true;

/** What TLS tells of the key. */
function keyMembers(pair) {
  if (pair?.numbers !== undefined) {
    const { n, e } = pair.numbers;
    const pubkey = copyOf(pair.plainDocument());
    const hex = (number) => number.toString(16).toUpperCase();
    return { modulus: hex(n), exponent: `0x${hex(e)}`, pubkey, bits: bitsOf(n) };
  }
  if (pair?.type !== "ec") return {};
  const { curve, name } = pair;
  return { pubkey: copyOf(pair.rawPublic()), bits: bitsOf(curve.order), asn1Curve: name, nistCurve: NIST[name] };
}

/** The certificate as TLS has always told it, its members in their order. */
function legacyOf(certificate) {
  const key = keyMembers(readable(() => publicKeyOf(certificate)));
  return {
    subject: objectOf(certificate.subject),
    issuer: objectOf(certificate.issuer),
    // Names that nobody can read count as one that fits to no host, or the subject would count instead.
    subjectaltname: otherNames(certificate) === null ? "DNS:" : otherNames(certificate),
    infoAccess: accessOf(certificate),
    ca: mayIssue(certificate),
    modulus: key.modulus,
    exponent: key.exponent,
    pubkey: key.pubkey,
    bits: key.bits,
    valid_from: timeText(certificate.from),
    valid_to: timeText(certificate.to),
    fingerprint: fingerprint(certificate, "sha1"),
    fingerprint256: fingerprint(certificate, "sha256"),
    fingerprint512: fingerprint(certificate, "sha512"),
    ext_key_usage: usesOf(certificate),
    serialNumber: certificate.serial,
    raw: copyOf(certificate.bytes),
    asn1Curve: key.asn1Curve,
    nistCurve: key.nistCurve,
  };
}

const invalidName = () => failure(new TypeError("Invalid name"), "ERR_INVALID_ARG_VALUE");
/** What `find` answers; a certificate whose names cannot be read is for nobody, and Node says so. */
function matched(find) {
  try {
    return find();
  } catch {
    throw failure(new Error("Operation failed"), "ERR_CRYPTO_OPERATION_FAILED");
  }
}
const dateOf = (seconds) => new Date(seconds === undefined ? NaN : seconds * 1000);

/** In a number before or after a dot, where others would take it for an octal one. */
const LEADING_ZERO = /(^|[.:])0\d+\.|\.0\d/;
/** The bytes of an address as a caller writes it. */
function addressOf(text) {
  if (isIPv4(text) && !LEADING_ZERO.test(text)) return Uint8Array.from(text.split("."), Number);
  const bytes = /[%\0]/.test(text) || LEADING_ZERO.test(text) ? undefined : bytesOfIPv6(text);
  if (bytes === undefined) throw invalidName();
  return bytes;
}

/** By the object of `NativeX509Certificate`: its certificate, and the object of its issuer where a connection knows it. */
const kept = new WeakMap();
const certificateOf = (value) => kept.get(value)?.certificate;
const isX509Certificate = (value) => kept.has(value);

/** Node takes the methods from the prototype and calls them on its own objects. */
class NativeX509Certificate {
  constructor(source, known = kept.get(source) ?? { certificate: parsed(source) }) {
    kept.set(this, known);
  }
  subject() {
    return linesOf(certificateOf(this).subject);
  }
  issuer() {
    return linesOf(certificateOf(this).issuer);
  }
  subjectAltName() {
    const names = otherNames(certificateOf(this));
    if (names === null)
      throw failure(new Error("Failed to format subject alternative name"), "ERR_CRYPTO_OPERATION_FAILED");
    return names;
  }
  infoAccess() {
    return accessOf(certificateOf(this));
  }
  validFrom() {
    return timeText(certificateOf(this).from);
  }
  validTo() {
    return timeText(certificateOf(this).to);
  }
  validFromDate() {
    return dateOf(certificateOf(this).from);
  }
  validToDate() {
    return dateOf(certificateOf(this).to);
  }
  signatureAlgorithm() {
    return signatureName(certificateOf(this).algorithmIdentifier);
  }
  signatureAlgorithmOid() {
    return certificateOf(this).algorithmIdentifier;
  }
  fingerprint() {
    return fingerprint(certificateOf(this), "sha1");
  }
  fingerprint256() {
    return fingerprint(certificateOf(this), "sha256");
  }
  fingerprint512() {
    return fingerprint(certificateOf(this), "sha512");
  }
  keyUsage() {
    return usesOf(certificateOf(this));
  }
  serialNumber() {
    return certificateOf(this).serial;
  }
  pem() {
    return writePem("CERTIFICATE", base64Of(certificateOf(this).bytes, "base64"));
  }
  raw() {
    return copyOf(certificateOf(this).bytes);
  }
  publicKey() {
    return KeyObjectHandle.ofPair(kKeyTypePublic, publicKeyOf(certificateOf(this)));
  }

  checkCA() {
    return mayIssue(certificateOf(this));
  }
  checkHost(host, flags) {
    if (host.includes("\0")) throw invalidName();
    return matched(() => matchingHost(certificateOf(this), host, flags));
  }
  checkEmail(mailbox, flags) {
    if (mailbox.includes("\0")) throw invalidName();
    return matched(() => matchingMailbox(certificateOf(this), mailbox, flags)) && mailbox;
  }
  checkIP(text) {
    const address = addressOf(text);
    return readable(() => hasAddress(certificateOf(this), address)) ? text : undefined;
  }
  checkIssued(other) {
    const [certificate, issuer] = [this, other].map(certificateOf);
    return (
      readable(() => canHaveIssued(issuer, certificate) && fitsAlgorithm(certificate, publicKeyOf(issuer))) === true
    );
  }
  checkPrivateKey({ pair }) {
    return readable(() => publicKeyOf(certificateOf(this)).equals(pair)) === true;
  }
  verify({ pair }) {
    return readable(() => isSignedBy(certificateOf(this), pair)) === true;
  }
  toLegacy() {
    return legacyOf(certificateOf(this));
  }
  getIssuerCert() {
    return kept.get(this).issuer;
  }
}

/** The object of a certificate that is read already, whose issuer has the object `issuer`. */
const nativeOf = (certificate, issuer) => new NativeX509Certificate(undefined, { certificate, issuer });

module.exports = {
  certificatesIn,
  createX509CertificateClass: (create) => create(NativeX509Certificate),
  isX509Certificate,
  legacyOf,
  nativeOf,
  parsed,
  readable,
  publicKeyOf,
};
