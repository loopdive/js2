// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads a certificate (X.509, RFC 5280): whose public key it is, who says so, and until when. */
import { DerReader, countedBits, hexOf } from "../cryptography/der.js";
import { equalBytes } from "../cryptography/equal-bytes.js";
import { textOfLatin1 } from "../cryptography/number-bytes.js";
import { readName } from "./names.js";
import type { Name } from "./names.js";
import { dotted } from "./object-names.js";

const [UTC_TIME, FULL_TIME] = [0x17, 0x18];

/** A document with the signature of its issuer. */
export interface Signed {
  /** What the issuer signed, how, and the signature. */
  readonly signed: Uint8Array;
  readonly algorithm: Uint8Array;
  readonly algorithmIdentifier: string;
  readonly signature: Uint8Array;
}

export interface Certificate extends Signed {
  readonly bytes: Uint8Array;
  readonly version: number;
  /** In hexadecimal digits, with a sign where it is negative. */
  readonly serial: string;
  readonly issuer: Name;
  readonly subject: Name;
  /** The same as the document that others compare. */
  readonly subjectBytes: Uint8Array;
  /** Seconds since 1970, or undefined where it is no time. */
  readonly from: number | undefined;
  readonly to: number | undefined;
  /** The document of the public key. */
  readonly key: Uint8Array;
  /** By the identifier, as `extensions.ts` reads them. */
  readonly extensions: ReadonlyMap<string, Uint8Array>;
  /** Those of them that nobody may skip who does not know them. */
  readonly critical: readonly string[];
}

export const isTime = ({ kind }: DerReader): boolean => kind === UTC_TIME || kind === FULL_TIME;

/** Two digits for the year stand for 1950 to 2049. */
export function readTime(reader: DerReader): number | undefined {
  const kind = reader.kind;
  if (!isTime(reader)) throw new Error("no time");
  const text = textOfLatin1(reader.contents());
  const digits = (kind === UTC_TIME ? /^(\d\d)(\d{10})(Z|[+-]\d{4})$/ : /^(\d{4})(\d{10})(Z|[+-]\d{4})$/).exec(text);
  if (!digits) throw new Error("no time");
  // RFC 5280 wants the time of Greenwich.
  if (digits[3] !== "Z") return undefined;
  const given = Number(digits[1]);
  const year = kind === FULL_TIME ? given : given < 50 ? 2000 + given : 1900 + given;
  const [month, day, hour, minute, second] = digits[2]!.match(/../g)!.map(Number) as [number, number, number, number, number]; // prettier-ignore
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  const isDay = date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  if (!isDay || hour > 23 || minute > 59 || second > 59) return undefined;
  return date.getTime() / 1000 + hour * 3600 + minute * 60 + second;
}

/** The bytes of an integer as OpenSSL writes it: whole bytes, and a minus sign before a negative one. */
export function serialOf(bytes: Uint8Array): string {
  if (bytes.every((byte) => byte === 0)) return "0";
  const isNegative = bytes[0]! >= 0x80;
  const size = BigInt(`0x${hexOf(bytes)}`);
  const digits = (isNegative ? (1n << BigInt(8 * bytes.length)) - size : size).toString(16).toUpperCase();
  return `${isNegative ? "-" : ""}${digits.length % 2 === 0 ? "" : "0"}${digits}`;
}

export function readExtensions(list: DerReader): Pick<Certificate, "extensions" | "critical"> {
  const critical: string[] = [];
  const extensions = new Map<string, Uint8Array>();
  for (const reader of list.all((one) => one.sequence()))
    reader.exactly(() => {
      const identifier = dotted(reader.identifier());
      if (reader.flag()) critical.push(identifier);
      // RFC 5280 forbids a second one: which of the two holds is not for a reader to choose.
      if (extensions.has(identifier)) throw new Error("extension twice");
      extensions.set(identifier, reader.octets());
    });
  return { extensions, critical };
}

/** The identifier of an algorithm, which may have one part more. */
export const algorithmIdentifier = (algorithm: Uint8Array): string =>
  DerReader.outer(algorithm).exactly((reader) => {
    const identifier = dotted(reader.identifier());
    if (reader.kind !== undefined) reader.whole();
    return identifier;
  });

/** The document that `bytes` start with. `read` reads what is signed, and gets a check for the algorithm named there. */
export function readSigned<Contents>(
  bytes: Uint8Array,
  read: (reader: DerReader, checkAlgorithm: () => void) => Contents,
): Contents & Signed {
  return DerReader.outer(bytes).exactly((outer) => {
    const signed = outer.whole();
    const algorithm = outer.whole();
    const contents = DerReader.outer(signed).exactly((reader) =>
      read(reader, () => {
        // The issuer names its algorithm in what it signs too, so that nobody can put another one outside.
        if (!equalBytes(reader.whole(), algorithm)) throw new Error("two algorithms");
      }),
    );
    const algorithmName = algorithmIdentifier(algorithm);
    return { ...contents, signed, algorithm, algorithmIdentifier: algorithmName, signature: outer.bits() };
  });
}

/** Throws where `bytes` do not start with a certificate. */
export function readCertificate(bytes: Uint8Array): Certificate {
  const whole = new DerReader(bytes).whole();
  return { bytes: whole, ...readSigned(whole, readContents) };
}

function readContents(reader: DerReader, checkAlgorithm: () => void): Omit<Certificate, "bytes" | keyof Signed> {
  const version = reader.has(0) ? reader.numbered(0).exactly((one) => serialOf(one.integerBytes())) : "0";
  const serial = serialOf(reader.integerBytes());
  checkAlgorithm();
  const issuer = readName(reader.sequence());
  const [from, to] = reader.sequence().exactly((validity) => [readTime(validity), readTime(validity)]);
  const subjectBytes = reader.whole();
  const subject = readName(DerReader.outer(subjectBytes));
  const key = reader.whole();
  DerReader.outer(key).exactly((document) => {
    algorithmIdentifier(document.whole());
    document.anyBits();
  });
  // Unique identifiers of issuer and subject, which nobody uses.
  for (const kind of [0x81, 0x82]) if (reader.kind === kind) countedBits(reader.contents());
  const further = reader.has(3)
    ? reader.numbered(3).exactly((one) => readExtensions(one.sequence()))
    : { extensions: new Map<string, Uint8Array>(), critical: [] };
  return { version: parseInt(version, 16) + 1, serial, issuer, subject, subjectBytes, from, to, key, ...further };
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
