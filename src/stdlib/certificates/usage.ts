// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the key of a certificate may be used for, and whether one certificate can have issued another. */
import { equalBytes } from "../cryptography/equal-bytes.js";
import type { Certificate } from "./certificate.js";
import { authorityOf, checkExtensions, constraintsOf, keyUsageOf, subjectKeyOf } from "./extensions.js";
import { DIRECTORY, readDirectory } from "./general-names.js";
import { keyOf } from "./names.js";

/** A bit of the first byte of the usage. */
const SIGNS_CERTIFICATES = 0x04;

/** Every use is allowed where the certificate says nothing. */
function mayBeUsed(certificate: Certificate, use: number): boolean {
  const usage = keyUsageOf(certificate);
  return usage === undefined || (usage[0]! & use) !== 0;
}

/** Whether the certificate says that others may be issued with its key. Throws where an extension cannot be read. */
export function isIssuer(certificate: Certificate): boolean {
  checkExtensions(certificate);
  return constraintsOf(certificate) === true && mayBeUsed(certificate, SIGNS_CERTIFICATES);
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

/**
 * Whether `issuer` can have issued `certificate`, by all that they say; the signature is not looked at. Throws where an
 * extension of either cannot be read.
 */
export function canHaveIssued(issuer: Certificate, certificate: Certificate): boolean {
  if (keyOf(issuer.subject) !== keyOf(certificate.issuer)) return false;
  checkExtensions(issuer);
  checkExtensions(certificate);
  return fitsAuthority(certificate, issuer) && mayBeUsed(issuer, SIGNS_CERTIFICATES);
}
