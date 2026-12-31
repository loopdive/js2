// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a certificate is for a host, a mailbox or an address (RFC 6125), by the rules that OpenSSL has. */
import { equalBytes } from "../cryptography/equal-bytes.js";
import { textOfLatin1 } from "../cryptography/number-bytes.js";
import type { Certificate } from "./certificate.js";
import { ALTERNATIVE_NAMES } from "./extensions.js";
import { ADDRESS, EMAIL, HOST, MAILBOX, OTHER, UTF8_TEXT, readGeneralNames, readOther } from "./general-names.js";
import type { GeneralName } from "./general-names.js";
import { textOf } from "./names.js";

/** What a caller may ask for, as bits of one number. */
const ALWAYS_SUBJECT = 0x01;
const NO_WILDCARDS = 0x02;
const NO_PARTIAL_WILDCARDS = 0x04;
const WILDCARDS_FOR_MANY_LABELS = 0x08;
const ONE_LABEL_BELOW = 0x10;
const NEVER_SUBJECT = 0x20;

const [COMMON_NAME, EMAIL_ADDRESS] = ["2.5.4.3", "1.2.840.113549.1.9.1"];

const lower = (text: string): string => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** One letter for each byte of its UTF-8. */
const byteText = (text: string): string => textOfLatin1(new TextEncoder().encode(text));

function isSameHost(pattern: string, host: string, flags: number): boolean {
  let name = pattern;
  // A host that starts with a dot stands for all below it.
  if (host.length > 1 && host[0] === "." && pattern.length > host.length) {
    const more = pattern.slice(0, pattern.length - host.length);
    const isAllowed = !more.includes("\0") && !(flags & ONE_LABEL_BELOW && more.includes("."));
    if (isAllowed) name = pattern.slice(more.length);
  }
  return !name.includes("\0") && lower(name) === lower(host);
}

/** Where the star of the pattern is, or -1 where it has none that counts. */
function starOf(pattern: string, flags: number): number {
  const labels = pattern.split(".");
  if (labels.length < 3 || !labels.every((label) => /^[a-z0-9*]([a-z0-9*-]*[a-z0-9*])?$/i.test(label))) return -1;
  const [first] = labels as [string];
  const star = first.indexOf("*");
  const isAtAnEnd = star === 0 || star === first.length - 1;
  // What is left of the label must not end with a hyphen either.
  if (star < 0 || !isAtAnEnd || first.endsWith("-*") || pattern.indexOf("*", star + 1) >= 0 || /^xn--/i.test(first))
    return -1;
  return flags & NO_PARTIAL_WILDCARDS && first !== "*" ? -1 : star;
}

function fitsHost(pattern: string, host: string, flags: number): boolean {
  const isGroup = host.length > 1 && host[0] === ".";
  const star = flags & NO_WILDCARDS || isGroup ? -1 : starOf(pattern, flags);
  if (star < 0) return isSameHost(pattern, host, flags);
  const [before, after] = [lower(pattern.slice(0, star)), lower(pattern.slice(star + 1))];
  const given = lower(host);
  if (given.length < before.length + after.length || !given.startsWith(before) || !given.endsWith(after)) return false;
  const covered = given.slice(before.length, given.length - after.length);
  if (covered === "*") return true;
  const isWholeLabel = pattern.startsWith("*.");
  if (isWholeLabel ? covered === "" : given.startsWith("xn--")) return false;
  return (isWholeLabel && flags & WILDCARDS_FOR_MANY_LABELS ? /^[a-z0-9.-]*$/ : /^[a-z0-9-]*$/).test(covered);
}

/** The part before the @ must be the same letter by letter, the host after it not. */
function fitsMailbox(pattern: string, mailbox: string): boolean {
  if (pattern.length !== mailbox.length) return false;
  const at = Math.max(pattern.lastIndexOf("@"), mailbox.lastIndexOf("@"));
  if (at <= 0) return pattern === mailbox;
  return pattern.slice(0, at) === mailbox.slice(0, at) && isSameHost(pattern.slice(at), mailbox.slice(at), 0);
}

const alternatives = (certificate: Certificate): GeneralName[] => {
  const bytes = certificate.extensions.get(ALTERNATIVE_NAMES);
  return bytes === undefined ? [] : readGeneralNames(bytes);
};

/** The first name that fits. The subject counts only where no other name of the kind is there. */
function matching(
  certificate: Certificate,
  names: readonly string[],
  attribute: string,
  flags: number,
  fits: (pattern: string) => boolean,
): string | undefined {
  const found = names.find((name) => name !== "" && fits(name));
  if (found !== undefined) return found;
  if (flags & NEVER_SUBJECT || (names.length > 0 && !(flags & ALWAYS_SUBJECT))) return undefined;
  return certificate.subject
    .flat()
    .filter(({ kind }) => kind === attribute)
    .map((part) => {
      const name = textOf(part);
      if (name === undefined) throw new Error("the name is no text");
      return byteText(name);
    })
    .find((name) => name !== "" && fits(name));
}

/** The name in the certificate that `host` fits to, or undefined. Throws where its other names cannot be read. */
export function matchingHost(certificate: Certificate, host: string, flags: number): string | undefined {
  const names = alternatives(certificate).filter(({ kind }) => kind === HOST);
  const given = byteText(host);
  const fits = (pattern: string) => fitsHost(pattern, given, flags);
  return matching(
    certificate,
    names.map(({ bytes }) => textOfLatin1(bytes)),
    COMMON_NAME,
    flags,
    fits,
  );
}

export function matchingMailbox(certificate: Certificate, mailbox: string, flags: number): string | undefined {
  const names = alternatives(certificate).flatMap(({ kind, bytes }) => {
    if (kind === EMAIL) return [textOfLatin1(bytes)];
    if (kind !== OTHER) return [];
    const other = readOther(bytes);
    return other.kind === MAILBOX && other.tag === UTF8_TEXT ? [textOfLatin1(other.bytes)] : [];
  });
  const given = byteText(mailbox);
  return matching(certificate, names, EMAIL_ADDRESS, flags, (pattern) => fitsMailbox(pattern, given));
}

export const hasAddress = (certificate: Certificate, address: Uint8Array): boolean =>
  alternatives(certificate).some(({ kind, bytes }) => kind === ADDRESS && equalBytes(bytes, address));
