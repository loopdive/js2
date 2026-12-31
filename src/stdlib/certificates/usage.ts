// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the key of a certificate may be used for, and whether one certificate can have issued another. */
import { equalBytes } from "../cryptography/equal-bytes.js";
import type { Certificate } from "./certificate.js";
import { authorityOf, checkExtensions, constraintsOf, keyUsageOf, subjectKeyOf } from "./extensions.js";
import { DIRECTORY, readDirectory } from "./general-names.js";
import { keyOf } from "./names.js";

/** Bits of the first byte of the usage. */
export const SIGNS = 0x80;
export const HIDES_KEYS = 0x20;
export const AGREES_ON_KEYS = 0x08;
export const SIGNS_CERTIFICATES = 0x04;
export const SIGNS_REVOCATIONS = 0x02;

/** Every use is allowed where the certificate says nothing. */
export function mayBeUsed(certificate: Certificate, ...uses: readonly number[]): boolean {
  const usage = keyUsageOf(certificate);
  return usage === undefined || uses.some((use) => (usage[0]! & use) !== 0);
}

/** Whether the certificate says that others may be issued with its key. Throws where an extension cannot be read. */
export function isIssuer(certificate: Certificate): boolean {
  checkExtensions(certificate);
  return constraintsOf(certificate)?.isIssuer === true && mayBeUsed(certificate, SIGNS_CERTIFICATES);
}

/** Whether what a certificate says of its issuer's key fits to `issuer`. */
function fitsAuthority(certificate: Certificate, issuer: Certificate): boolean {
  const authority = authorityOf(certificate);
  if (authority === undefined) return true;
  const { key, names, serial } = authority;
  const own = subjectKeyOf(issuer);
  if (key !== undefined && own !== undefined && !equalBytes(key, own)) return false;
  const directory = names.find(({ kind }) => kind === DIRECTORY);
  if (directory !== undefined && keyOf(readDirectory(directory.bytes)) !== keyOf(issuer.issuer)) return false;
  return serial === undefined || serial === issuer.serial;
}

/** Whether `certificate` names `issuer` as its issuer. Throws where an extension of either cannot be read. */
export function names(certificate: Certificate, issuer: Certificate): boolean {
  if (keyOf(issuer.subject) !== keyOf(certificate.issuer)) return false;
  checkExtensions(issuer);
  checkExtensions(certificate);
  return fitsAuthority(certificate, issuer);
}
/** The same, and whether `issuer` may issue any; the signature is not looked at. */
export const canHaveIssued = (issuer: Certificate, certificate: Certificate): boolean =>
  names(certificate, issuer) && mayBeUsed(issuer, SIGNS_CERTIFICATES);
