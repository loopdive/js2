// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads a certificate (X.509, RFC 5280): whose public key it is, who says so, and until when. */
import { BOOLEAN, DerReader, hexOf } from "../cryptography/der.js";
import { readName, textOfLatin1 } from "./names.js";
import type { Name } from "./names.js";
import { dotted } from "./object-names.js";

const [UTC_TIME, FULL_TIME] = [0x17, 0x18];

/** The identifiers of the extensions that js2 reads. */
export const SUBJECT_KEY = "2.5.29.14";
export const KEY_USAGE = "2.5.29.15";
export const ALTERNATIVE_NAMES = "2.5.29.17";
export const BASIC_CONSTRAINTS = "2.5.29.19";
export const AUTHORITY_KEY = "2.5.29.35";
export const EXTENDED_USAGE = "2.5.29.37";
export const ACCESS = "1.3.6.1.5.5.7.1.1";

export interface Extension {
  readonly isCritical: boolean;
  readonly bytes: Uint8Array;
}

export interface Certificate {
  readonly bytes: Uint8Array;
  /** 1 to 3. */
  readonly version: number;
  /** In hexadecimal digits, with a sign where it is negative. */
  readonly serial: string;
  readonly issuer: Name;
  readonly subject: Name;
  /** Seconds since 1970, or undefined where it is no time. */
  readonly from: number | undefined;
  readonly to: number | undefined;
  /** The document of the public key. */
  readonly key: Uint8Array;
  readonly extensions: ReadonlyMap<string, Extension>;
  /** What the issuer signed, how, and the signature. */
  readonly signed: Uint8Array;
  readonly algorithm: Uint8Array;
  readonly algorithmIdentifier: string;
  readonly signature: Uint8Array;
}

/** Two digits for the year stand for 1950 to 2049. */
function readTime(reader: DerReader): number | undefined {
  const kind = reader.kind;
  if (kind !== UTC_TIME && kind !== FULL_TIME) throw new Error("no time");
  const text = textOfLatin1(reader.contents());
  const digits = (kind === UTC_TIME ? /^(\d\d)(\d{10})Z$/ : /^(\d{4})(\d{10})Z$/).exec(text);
  if (!digits) return undefined;
  const given = Number(digits[1]);
  const year = kind === FULL_TIME ? given : given < 50 ? 2000 + given : 1900 + given;
  const [month, day, hour, minute, second] = digits[2]!.match(/../g)!.map(Number) as [number, number, number, number, number]; // prettier-ignore
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const isDay = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  if (!isDay || hour > 23 || minute > 59 || second > 59) return undefined;
  return date.getTime() / 1000 + hour * 3600 + minute * 60 + second;
}

/** An integer as OpenSSL writes it: whole bytes, and a minus sign before a negative one. */
function serialOf(bytes: Uint8Array): string {
  if (bytes.every((byte) => byte === 0)) return "0";
  const isNegative = bytes[0]! >= 0x80;
  const size = BigInt(`0x${hexOf(bytes) || "0"}`);
  const digits = (isNegative ? (1n << BigInt(8 * bytes.length)) - size : size).toString(16).toUpperCase();
  return `${isNegative ? "-" : ""}${digits.length % 2 === 0 ? "" : "0"}${digits}`;
}

function readExtensions(reader: DerReader): Map<string, Extension> {
  const extensions = new Map<string, Extension>();
  const list = reader.numbered(3).sequence();
  while (list.kind !== undefined) {
    const entry = list.sequence();
    const identifier = dotted(entry.identifier());
    const isCritical = entry.kind === BOOLEAN && entry.contents()[0] !== 0;
    const bytes = entry.octets();
    entry.end();
    // RFC 5280 forbids a second one: which of the two holds is not for a reader to choose.
    if (extensions.has(identifier)) throw new Error("extension twice");
    extensions.set(identifier, { isCritical, bytes });
  }
  return extensions;
}

/** Throws where `bytes` do not start with a certificate. */
export function readCertificate(bytes: Uint8Array): Certificate {
  const whole = new DerReader(bytes).whole();
  const outer = DerReader.outer(whole);
  const signed = outer.whole();
  const algorithm = outer.whole();
  const signature = outer.bits();
  outer.end();

  const reader = DerReader.outer(signed);
  const version = reader.has(0) ? Number(reader.numbered(0).integer()) + 1 : 1;
  const serial = serialOf(reader.integerBytes());
  // The issuer names its algorithm in what it signs too, so that nobody can put another one outside.
  if (hexOf(reader.whole()) !== hexOf(algorithm)) throw new Error("two algorithms");
  const issuer = readName(reader.sequence());
  const validity = reader.sequence();
  const from = readTime(validity);
  const to = readTime(validity);
  const subject = readName(reader.sequence());
  const key = reader.whole();
  // Unique identifiers of issuer and subject, which nobody uses.
  while (reader.kind === 0x81 || reader.kind === 0x82) reader.whole();
  const extensions = reader.has(3) ? readExtensions(reader) : new Map<string, Extension>();
  reader.end();
  return {
    bytes: whole,
    version,
    serial,
    issuer,
    subject,
    from,
    to,
    key,
    extensions,
    signed,
    algorithm,
    algorithmIdentifier: dotted(DerReader.outer(algorithm).identifier()),
    signature,
  };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Such as "Nov  6 18:42:21 2118 GMT". */
export function timeText(seconds: number | undefined): string {
  if (seconds === undefined) return "Bad time value";
  const date = new Date(seconds * 1000);
  const clock = [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()];
  const time = clock.map((part) => String(part).padStart(2, "0")).join(":");
  const day = String(date.getUTCDate()).padStart(2);
  return `${MONTHS[date.getUTCMonth()]} ${day} ${time} ${date.getUTCFullYear()} GMT`;
}
