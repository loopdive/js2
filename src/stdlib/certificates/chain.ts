// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a chain of certificates leads to one that the program trusts (RFC 5280, section 6). */
import { equalBytes } from "../cryptography/equal-bytes.js";
import type { Certificate, Signed } from "./certificate.js";
import type { ChainFailure } from "./chain-failures.js";
import { ALTERNATIVE_NAMES, CONSTRAINTS, KEY_USAGE, NAME_CONSTRAINTS } from "./extensions.js";
import { checkExtensions, constraintsOf, furtherUses, netscapeUses } from "./extensions.js";
import { NameChecks } from "./name-constraints.js";
import { keyOf } from "./names.js";
import type { RevocationList } from "./revocation.js";
import { AGREES_ON_KEYS, HIDES_KEYS, SIGNS, SIGNS_CERTIFICATES, SIGNS_REVOCATIONS, mayBeUsed, names } from "./usage.js";

/** What needs the keys, which this module does not read. */
export interface KeyChecks {
  /** Whether the key of `issuer` is of the kind that the signature of `document` needs. */
  fits(document: Signed, issuer: Certificate): boolean;
  isSigned(document: Signed, issuer: Certificate): boolean;
  /** How many bits of work the key or the signature withstands; 0 where nobody knows. */
  strengthOfKey(certificate: Certificate): number;
  strengthOfSignature(certificate: Certificate): number;
}

export interface Trust {
  /** The certificates that the program trusts and whose subject has that key. */
  issuersNamed(key: string): readonly Certificate[];
  readonly revocations: readonly RevocationList[];
  /** Whether a certificate below a root may be trusted on its own. */
  readonly allowsPartial: boolean;
  /** So many bits of work each key and signature must withstand. */
  readonly leastStrength: number;
  /** Whether the certificate must be one for a server, or one for a client. */
  readonly isForServer: boolean;
  /** In seconds since 1970. */
  readonly now: number;
  readonly keys: KeyChecks;
}

/** Certificates below the root. OpenSSL takes 100, but each costs a signature, whoever sent it. */
const MOST = 20;

/** Extensions that are read here, or only say something that a chain without policies does not ask. */
const KNOWN = new Set([
  ...[KEY_USAGE, ALTERNATIVE_NAMES, CONSTRAINTS, NAME_CONSTRAINTS, "2.5.29.31", "2.5.29.37", "2.16.840.1.113730.1.1"],
  ...["2.5.29.32", "2.5.29.33", "2.5.29.36", "2.5.29.54", "1.3.6.1.5.5.7.48.1.5"],
]);
const PROXY = "1.3.6.1.5.5.7.1.14";

interface Purpose {
  readonly further: readonly string[];
  readonly uses: readonly number[];
  /** The bit in Netscape's extension. */
  readonly netscape: number;
}
const FOR_SERVERS: Purpose = {
  // The second and third are those of Microsoft and Netscape, from when strong ciphers were not for all.
  further: ["1.3.6.1.5.5.7.3.1", "1.3.6.1.4.1.311.10.3.3", "2.16.840.1.113730.4.1"],
  uses: [SIGNS, HIDES_KEYS, AGREES_ON_KEYS],
  netscape: 0x40,
};
const FOR_CLIENTS: Purpose = { further: ["1.3.6.1.5.5.7.3.2"], uses: [SIGNS, AGREES_ON_KEYS], netscape: 0x80 };

/** What `read` answers; false where the certificate cannot be read. */
function holds(read: () => boolean): boolean {
  try {
    return read();
  } catch {
    return false;
  }
}

/** Whether nothing that the certificates say speaks against `issuer` as the issuer. */
const isLikelyIssuer = (issuer: Certificate, certificate: Certificate, keys: KeyChecks): boolean =>
  holds(() => names(certificate, issuer) && keys.fits(certificate, issuer));
const isSelfIssued = ({ subject, issuer }: Certificate): boolean => keyOf(subject) === keyOf(issuer);

type OnFailure = (failure: ChainFailure) => void;
/** Tells of a wrong time; true without one. */
function isInTime({ from, to }: Pick<Certificate, "from" | "to">, now: number, fail: OnFailure = () => {}): boolean {
  const failures: ChainFailure[] = [];
  if (from === undefined) failures.push("ERROR_IN_CERT_NOT_BEFORE_FIELD");
  else if (from > now) failures.push("CERT_NOT_YET_VALID");
  if (to === undefined) failures.push("ERROR_IN_CERT_NOT_AFTER_FIELD");
  else if (to <= now) failures.push("CERT_HAS_EXPIRED");
  failures.forEach(fail);
  return failures.length === 0;
}

/** The first one that is valid now, or that which was so last. */
function best(issuers: readonly Certificate[], now: number): Certificate | undefined {
  const inTime = issuers.find((issuer) => isInTime(issuer, now));
  return inTime ?? issuers.reduce<Certificate | undefined>((last, one) => (last && (last.to ?? 0) >= (one.to ?? 0) ? last : one), undefined); // prettier-ignore
}

interface Path {
  /** From the certificate itself up. */
  readonly chain: Certificate[];
  readonly failure: ChainFailure | undefined;
}

/** Puts issuer upon issuer, those that the program trusts first. */
function findPath(leaf: Certificate, given: readonly Certificate[], trust: Trust): Path {
  const { keys, now } = trust;
  const chain = [leaf];
  const left = new Set(given);
  const trusted = (failure?: ChainFailure): Path => ({ chain, failure });
  let isAmongTrusted = false;
  while (chain.length <= MOST + 1) {
    const last = chain.at(-1)!;
    const isRoot = isLikelyIssuer(last, last, keys);
    // Another one may have the name of a root, and even say that it has its key: only the same bytes count.
    const fits = (one: Certificate) => (isRoot ? equalBytes(one.bytes, last.bytes) : isLikelyIssuer(one, last, keys));
    const issuer = best(trust.issuersNamed(keyOf(last.issuer)).filter(fits), now);
    if (issuer !== undefined) {
      if (!isRoot) chain.push(issuer);
      if (trust.allowsPartial || isLikelyIssuer(issuer, issuer, keys)) return trusted();
      isAmongTrusted = true;
      continue;
    }
    // What the other side sent is of no use above a certificate that the program trusts.
    if (isRoot || isAmongTrusted) break;
    const next = best(
      [...left].filter(
        (one) =>
          !chain.some(({ bytes }) => equalBytes(bytes, one.bytes)) &&
          isLikelyIssuer(one, last, keys) &&
          mayBeUsed(one, SIGNS_CERTIFICATES),
      ),
      now,
    );
    if (next === undefined) break;
    left.delete(next);
    chain.push(next);
  }
  if (chain.length > MOST + 1) return trusted("CERT_CHAIN_TOO_LONG");
  const isKnown = () => trust.issuersNamed(keyOf(leaf.subject)).some(({ bytes }) => equalBytes(bytes, leaf.bytes));
  if (trust.allowsPartial && !isAmongTrusted && isKnown()) return { chain: [leaf], failure: undefined };
  if (isLikelyIssuer(chain.at(-1)!, chain.at(-1)!, keys))
    return trusted(chain.length === 1 ? "DEPTH_ZERO_SELF_SIGNED_CERT" : "SELF_SIGNED_CERT_IN_CHAIN");
  return trusted(isAmongTrusted ? "UNABLE_TO_GET_ISSUER_CERT" : "UNABLE_TO_GET_ISSUER_CERT_LOCALLY");
}

/** Whether the certificate may stand above another one. */
function mayStandAbove(certificate: Certificate, keys: KeyChecks): boolean {
  if (!mayBeUsed(certificate, SIGNS_CERTIFICATES)) return false;
  const constraints = constraintsOf(certificate);
  return constraints === undefined ? isOldIssuer(certificate, keys) : constraints.isIssuer;
}
/** From before there was a way to say so. */
const isOldIssuer = (certificate: Certificate, keys: KeyChecks): boolean =>
  certificate.extensions.has(KEY_USAGE) ||
  (certificate.version === 1 && isLikelyIssuer(certificate, certificate, keys));

function hasPurpose(certificate: Certificate, isLeaf: boolean, purpose: Purpose, keys: KeyChecks): boolean {
  const { further, uses, netscape } = purpose;
  checkExtensions(certificate);
  const named = furtherUses(certificate);
  if (named !== undefined && !named.some((one) => further.includes(one))) return false;
  if (!isLeaf) return mayStandAbove(certificate, keys);
  const kinds = netscapeUses(certificate);
  return (kinds === undefined || ((kinds[0] ?? 0) & netscape) !== 0) && mayBeUsed(certificate, ...uses);
}

/** What each certificate says that it is for. */
function checkUses(chain: readonly Certificate[], { isForServer, keys }: Trust, fail: OnFailure): void {
  const purpose = isForServer ? FOR_SERVERS : FOR_CLIENTS;
  /** Issuers between, without those that only have a new key. */
  let between = 0;
  for (const [depth, certificate] of chain.entries()) {
    if (certificate.critical.some((one) => !KNOWN.has(one) && one !== PROXY)) fail("UNHANDLED_CRITICAL_EXTENSION");
    if (certificate.extensions.has(PROXY)) fail("PROXY_CERTIFICATES_NOT_ALLOWED");
    // An old one is good enough at the top, where the program trusts it.
    if (depth > 0 && depth < chain.length - 1 && !certificate.extensions.has(CONSTRAINTS)) fail("INVALID_CA");
    if (!holds(() => hasPurpose(certificate, depth === 0, purpose, keys))) fail("INVALID_PURPOSE");
    if (depth > 1 && !holds(() => between <= (constraintsOf(certificate)?.below ?? Infinity)))
      fail("PATH_LENGTH_EXCEEDED");
    if (depth > 0 && !isSelfIssued(certificate)) between++;
  }
}

function checkStrength(chain: readonly Certificate[], { keys, leastStrength }: Trust, fail: OnFailure): void {
  for (const [depth, certificate] of chain.entries()) {
    if (depth > 0 && keys.strengthOfKey(certificate) < leastStrength) fail("CA_KEY_TOO_SMALL");
    // Nobody relies on the signature of what is trusted already.
    if (depth < chain.length - 1 && keys.strengthOfSignature(certificate) < leastStrength) fail("CA_MD_TOO_WEAK");
  }
}

/** With any list, there must be one for each issuer. */
function checkRevocations(chain: readonly Certificate[], trust: Trust, fail: OnFailure): void {
  const { revocations, now, keys } = trust;
  if (revocations.length === 0) return;
  for (const [depth, certificate] of chain.entries()) {
    const issuer = chain[depth + 1] ?? certificate;
    const issuerKey = keyOf(certificate.issuer);
    const lists = revocations.filter((list) => list.issuerKey === issuerKey);
    const isCurrent = ({ from, to }: RevocationList) =>
      from !== undefined && from <= now && (to === null || (to !== undefined && to > now));
    const list = lists.find(isCurrent) ?? lists[0];
    if (list === undefined) {
      fail("UNABLE_TO_GET_CRL");
      continue;
    }
    if (!holds(() => mayBeUsed(issuer, SIGNS_REVOCATIONS))) fail("KEYUSAGE_NO_CRL_SIGN");
    if (list.from === undefined) fail("ERROR_IN_CRL_LAST_UPDATE_FIELD");
    else if (list.from > now) fail("CRL_NOT_YET_VALID");
    if (list.to === undefined) fail("ERROR_IN_CRL_NEXT_UPDATE_FIELD");
    else if (list.to !== null && list.to <= now) fail("CRL_HAS_EXPIRED");
    if (!keys.isSigned(list, issuer)) fail("CRL_SIGNATURE_FAILURE");
    if (list.hasUnknown) fail("UNHANDLED_CRITICAL_CRL_EXTENSION");
    if (lists.some(({ serials }) => serials.has(certificate.serial))) fail("CERT_REVOKED");
  }
}

/** From the top down, so that what speaks against the certificate itself comes last. */
function checkSignatures(chain: readonly Certificate[], trust: Trust, fail: OnFailure): void {
  const { keys, now, allowsPartial } = trust;
  const top = chain.length - 1;
  const isWhole = allowsPartial || isLikelyIssuer(chain[top]!, chain[top]!, keys);
  if (!isWhole && top === 0) fail("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
  for (let depth = isWhole || top === 0 ? top : top - 1; depth >= 0; depth--) {
    const [certificate, issuer] = [chain[depth]!, chain[depth + 1]];
    if (issuer !== undefined) {
      if (!holds(() => mayBeUsed(issuer, SIGNS_CERTIFICATES))) fail("KEYUSAGE_NO_CERTSIGN");
      if (!keys.isSigned(certificate, issuer)) fail("CERT_SIGNATURE_FAILURE");
    }
    isInTime(certificate, now, fail);
  }
}

function checkNames(chain: readonly Certificate[], fail: OnFailure): void {
  const checks = new NameChecks();
  for (let depth = chain.length - 1; depth >= 0; depth--) {
    const certificate = chain[depth]!;
    if (depth > 0 && isSelfIssued(certificate)) continue;
    for (const issuer of chain.slice(depth + 1).reverse()) {
      if (!issuer.extensions.has(NAME_CONSTRAINTS)) continue;
      const failure = checks.failureOf(certificate, depth === 0, issuer);
      if (failure !== undefined) fail(failure);
    }
  }
}

export interface Verdict {
  readonly chain: readonly Certificate[];
  /** The last thing that speaks against the chain, as OpenSSL tells it; undefined where nothing does. */
  readonly failure: ChainFailure | undefined;
}

/** Whether `leaf` is to be trusted, with those that came with it. */
export function verifyChain(leaf: Certificate, given: readonly Certificate[], trust: Trust): Verdict {
  const failures: ChainFailure[] = [];
  const fail: OnFailure = (failure) => failures.push(failure);
  if (trust.keys.strengthOfKey(leaf) < trust.leastStrength) fail("EE_KEY_TOO_SMALL");
  const { chain, failure } = findPath(leaf, given, trust);
  if (failure !== undefined) fail(failure);
  checkUses(chain, trust, fail);
  checkStrength(chain, trust, fail);
  checkRevocations(chain, trust, fail);
  checkSignatures(chain, trust, fail);
  checkNames(chain, fail);
  return { chain, failure: failures.at(-1) };
}
