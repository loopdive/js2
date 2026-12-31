// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Makes certificates for tests, wrong ones too, which no tool makes. */
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject, KeyPairKeyObjectResult } from "node:crypto";

import { bits, hexOf, identifier, integer, nothing, numberedPart, octets, part, sequence } from "../../src/stdlib/cryptography/der.js"; // prettier-ignore

export type Bytes = Uint8Array<ArrayBufferLike>;

const [CONTEXT, UTF8, BOOLEAN, SET, UTC_TIME, FULL_TIME] = [0x80, 0x0c, 0x01, 0x31, 0x17, 0x18];
const bytesOf = (text: string): Bytes => new Uint8Array(Buffer.from(text, "utf8"));

/** An identifier with dots, in hexadecimal digits. */
export function digitsOf(dotted: string): string {
  const [first, second, ...rest] = dotted.split(".").map(Number) as [number, number, ...number[]];
  return [40 * first + second, ...rest]
    .map((number) => {
      const bytes = [number % 128];
      for (let left = Math.floor(number / 128); left > 0; left = Math.floor(left / 128))
        bytes.unshift(0x80 | (left % 128));
      return hexOf(Uint8Array.from(bytes));
    })
    .join("");
}

export const NAMES = {
  CN: "2.5.4.3",
  C: "2.5.4.6",
  O: "2.5.4.10",
  OU: "2.5.4.11",
  emailAddress: "1.2.840.113549.1.9.1",
};
/** Attributes, each a group of its own. A text, or the part itself. */
export const name = (...attributes: [keyof typeof NAMES | string, string | Bytes][]): Bytes =>
  sequence(
    ...attributes.map(([kind, value]) => {
      const dotted = NAMES[kind as keyof typeof NAMES] ?? kind;
      const text = typeof value === "string" ? part(UTF8, bytesOf(value)) : value;
      return part(SET, sequence(identifier(digitsOf(dotted)), text));
    }),
  );

const context = (number: number, contents: Bytes): Bytes => part(CONTEXT | number, contents);
export const host = (text: string): Bytes => context(2, bytesOf(text));
export const mailbox = (text: string): Bytes => context(1, bytesOf(text));
export const place = (text: string): Bytes => context(6, bytesOf(text));
export const address = (...bytes: number[]): Bytes => context(7, Uint8Array.from(bytes));
export const directory = (of: Bytes): Bytes => numberedPart(4, of);
export const registered = (dotted: string): Bytes => context(8, identifier(digitsOf(dotted)).subarray(2));
export const other = (dotted: string, value: Bytes): Bytes =>
  numberedPart(0, identifier(digitsOf(dotted)), numberedPart(0, value));

export const extension = (dotted: string, contents: Bytes, isCritical = false): Bytes =>
  sequence(identifier(digitsOf(dotted)), ...(isCritical ? [part(BOOLEAN, Uint8Array.of(0xff))] : []), octets(contents));
export const alternativeNames = (...names: Bytes[]): Bytes => extension("2.5.29.17", sequence(...names));
export const constraints = (isIssuer: boolean, below?: number): Bytes =>
  extension(
    "2.5.29.19",
    sequence(
      ...(isIssuer ? [part(BOOLEAN, Uint8Array.of(0xff))] : []),
      ...(below === undefined ? [] : [integer(below)]),
    ),
    true,
  );
/** `use` is the first byte of the bits. */
export const keyUsage = (use: number): Bytes => extension("2.5.29.15", part(0x03, Uint8Array.of(0, use)), true);
export const furtherUsage = (...dotted: string[]): Bytes =>
  extension("2.5.29.37", sequence(...dotted.map((one) => identifier(digitsOf(one)))));
export const keyIdentifier = (key: Bytes): Bytes => extension("2.5.29.14", octets(key));
export const authorityKey = (key: Bytes): Bytes => extension("2.5.29.35", sequence(context(0, key)));

/** By the type of the key that signs. */
const ALGORITHMS: Record<string, [identifier: string, digest: string | null]> = {
  rsa: ["1.2.840.113549.1.1.11", "sha256"],
  ec: ["1.2.840.10045.4.3.2", "sha256"],
  ed25519: ["1.3.101.112", null],
  ed448: ["1.3.101.113", null],
  // What nobody trusts any more.
  "rsa sha1": ["1.2.840.113549.1.1.5", "sha1"],
  "ec sha1": ["1.2.840.10045.4.1", "sha1"],
};

export interface Wanted {
  readonly subject?: Bytes;
  readonly issuer?: Bytes;
  readonly keys?: KeyPairKeyObjectResult;
  /** The key that signs; its own without one. */
  readonly signer?: KeyObject;
  readonly serial?: number | bigint;
  readonly from?: string;
  readonly to?: string;
  readonly extensions?: readonly Bytes[];
  readonly version?: 1 | 3;
  readonly signsWithSha1?: boolean;
}
export const KEYS = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

/** A time of 13 letters is one with two digits for the year. */
const time = (text: string): Bytes => part(text.length === 13 ? UTC_TIME : FULL_TIME, bytesOf(text));

export function certificate(wanted: Wanted = {}): Buffer {
  const { keys = KEYS, extensions = [], subject = name(["CN", "test"]) } = wanted;
  const { signer = keys.privateKey, issuer = subject, serial = 1 } = wanted;
  const { from = "200101000000Z", to = "20991231235959Z" } = wanted;
  const type = signer.asymmetricKeyType!;
  const [dotted, digest] = ALGORITHMS[wanted.signsWithSha1 ? `${type} sha1` : type]!;
  const algorithm = sequence(identifier(digitsOf(dotted)), ...(type === "rsa" ? [nothing()] : []));
  const signed = sequence(
    ...(wanted.version === 1 ? [] : [numberedPart(0, integer(2))]),
    integer(serial),
    algorithm,
    issuer,
    sequence(time(from), time(to)),
    subject,
    new Uint8Array(keys.publicKey.export({ format: "der", type: "spki" })),
    ...(extensions.length > 0 ? [numberedPart(3, sequence(...extensions))] : []),
  );
  return signedBy(signer, digest, signed, algorithm);
}
const signedBy = (signer: KeyObject, digest: string | null, signed: Bytes, algorithm: Bytes): Buffer =>
  Buffer.from(sequence(signed, algorithm, bits(new Uint8Array(sign(digest, signed, signer)))));

/** The names that those below an issuer may have, and those that they may not. */
export const nameConstraints = (permitted: readonly Bytes[], excluded: readonly Bytes[] = []): Bytes =>
  extension(
    "2.5.29.30",
    sequence(
      ...[permitted, excluded].flatMap((names, number) =>
        names.length === 0 ? [] : [numberedPart(number, ...names.map((one) => sequence(one)))],
      ),
    ),
    true,
  );

export interface WantedList {
  readonly issuer: Bytes;
  readonly signer: KeyObject;
  /** The serial numbers of what the issuer took back. */
  readonly serials?: readonly number[];
  readonly from?: string;
  readonly to?: string;
  readonly extensions?: readonly Bytes[];
}
/** A list of certificates that no longer count. */
export function revocationList(wanted: WantedList): Buffer {
  const { issuer, signer, serials = [], from = "200101000000Z", to = "20991231235959Z", extensions = [] } = wanted;
  const [dotted, digest] = ALGORITHMS[signer.asymmetricKeyType!]!;
  const algorithm = sequence(identifier(digitsOf(dotted)));
  const entries = serials.map((serial) => sequence(integer(serial), time(from)));
  const signed = sequence(
    integer(1),
    algorithm,
    issuer,
    time(from),
    time(to),
    ...(entries.length > 0 ? [sequence(...entries)] : []),
    ...(extensions.length > 0 ? [numberedPart(0, sequence(...extensions))] : []),
  );
  return signedBy(signer, digest, signed, algorithm);
}

export const keyDigest = ({ publicKey }: KeyPairKeyObjectResult): Bytes =>
  new Uint8Array(
    createHash("sha1")
      .update(publicKey.export({ format: "der", type: "spki" }))
      .digest(),
  );
