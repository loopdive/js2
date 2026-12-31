// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the key of a certificate may be used for, and whether one certificate can have issued another. */
import { BOOLEAN, DerReader, hexOf } from "../cryptography/der.js";
import { AUTHORITY_KEY, BASIC_CONSTRAINTS, EXTENDED_USAGE, KEY_USAGE, SUBJECT_KEY } from "./certificate.js";
import type { Certificate } from "./certificate.js";
import { DIRECTORY, readGeneralName } from "./general-names.js";
import { keyOf, readName } from "./names.js";
import { dotted } from "./object-names.js";

/** A bit of the first byte of the usage. */
const SIGNS_CERTIFICATES = 0x04;

/** Every use is allowed where the certificate says nothing. */
function mayBeUsed(certificate: Certificate, use: number): boolean {
  const extension = certificate.extensions.get(KEY_USAGE);
  if (extension === undefined) return true;
  // The number of bits that do not count, then the bits.
  const bits = new DerReader(extension.bytes).contents();
  return bits.length > 1 && (bits[1]! & use) !== 0;
}

/** The identifiers of further uses, or undefined where the certificate names none. */
export function furtherUses(certificate: Certificate): string[] | undefined {
  const extension = certificate.extensions.get(EXTENDED_USAGE);
  if (extension === undefined) return undefined;
  const reader = DerReader.outer(extension.bytes);
  const uses: string[] = [];
  while (reader.kind !== undefined) uses.push(dotted(reader.identifier()));
  return uses;
}

/** Whether the certificate says that others may be issued with its key. */
export function isIssuer(certificate: Certificate): boolean {
  const extension = certificate.extensions.get(BASIC_CONSTRAINTS);
  if (extension === undefined) return false;
  const reader = DerReader.outer(extension.bytes);
  const saysSo = reader.kind === BOOLEAN && reader.contents()[0] !== 0;
  return saysSo && mayBeUsed(certificate, SIGNS_CERTIFICATES);
}

/** Whether what a certificate says of its issuer's key fits to `issuer`. */
function fitsAuthority(certificate: Certificate, issuer: Certificate): boolean {
  const authority = certificate.extensions.get(AUTHORITY_KEY);
  if (authority === undefined) return true;
  const reader = DerReader.outer(authority.bytes);
  const own = issuer.extensions.get(SUBJECT_KEY);
  if (reader.kind === 0x80) {
    const key = hexOf(reader.contents());
    if (own !== undefined && key !== hexOf(new DerReader(own.bytes).octets())) return false;
  }
  if (reader.has(1)) {
    const names = reader.numbered(1);
    while (names.kind !== undefined) {
      const { kind, bytes } = readGeneralName(names);
      if (kind !== DIRECTORY) continue;
      if (keyOf(readName(DerReader.outer(bytes))) !== keyOf(issuer.issuer)) return false;
      break;
    }
  }
  return reader.kind !== 0x82 || BigInt(`0x${hexOf(reader.contents())}`) === BigInt(`0x${issuer.serial}`);
}

/** Whether `issuer` can have issued `certificate`, by all that they say; the signature is not looked at. */
export const canHaveIssued = (issuer: Certificate, certificate: Certificate): boolean =>
  keyOf(issuer.subject) === keyOf(certificate.issuer) &&
  fitsAuthority(certificate, issuer) &&
  mayBeUsed(issuer, SIGNS_CERTIFICATES);
