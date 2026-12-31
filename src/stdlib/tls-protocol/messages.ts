// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The messages of a handshake as bytes, and back. */
import { together } from "../cryptography/blocks.js";
import { hashOf } from "../cryptography/hmac.js";
import { bytesOfText } from "../cryptography/number-bytes.js";
import { sha256 } from "../cryptography/sha256.js";
import type { Extension, Extensions } from "./extensions.js";
import { readExtensions, writeExtensions } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import { ALERT, EXTENSION, MESSAGE, TLS12 } from "./numbers.js";
import { WireReader, number, numbers, vector } from "./wire.js";

export interface Message {
  readonly kind: number;
  /** Behind the kind and the length. */
  readonly body: Uint8Array;
  readonly bytes: Uint8Array;
}
export function message(kind: number, ...parts: readonly Uint8Array[]): Message {
  const body = together(parts);
  return { kind, body, bytes: together([number(kind, 1), vector(3, body)]) };
}

export interface ClientHello {
  readonly version: number;
  readonly random: Uint8Array;
  readonly sessionId: Uint8Array;
  readonly suites: readonly number[];
  readonly extensions: Extensions;
}
export const writeClientHello = (
  { random, sessionId, suites }: Omit<ClientHello, "extensions" | "version">,
  extensions: readonly Extension[],
): Message =>
  message(
    MESSAGE.clientHello,
    number(TLS12, 2),
    random,
    vector(1, sessionId),
    vector(2, ...numbers(suites, 2)),
    // No compression.
    vector(1, number(0, 1)),
    writeExtensions(extensions),
  );
export function readClientHello(body: Uint8Array): ClientHello {
  const reader = new WireReader(body);
  const [version, random, sessionId] = [reader.number(2), reader.bytes(32), reader.vector(1)];
  const suites = reader.inside(2).all((one) => one.number(2));
  reader.vector(1);
  // Very old clients end here.
  const extensions = reader.isAtEnd ? new Map() : readExtensions(reader);
  reader.end();
  return { version, random, sessionId, suites, extensions };
}

/** In the place of the server's random bytes: it wants another hello. */
export const RETRY = hashOf(sha256, bytesOfText("HelloRetryRequest"));

/** In the place of its last random bytes where a server that can TLS 1.3 takes less; so nobody between can bring that about. */
export const FALLBACK = Uint8Array.of(0x44, 0x4f, 0x57, 0x4e, 0x47, 0x52, 0x44, 1);

export interface ServerHello {
  readonly version: number;
  readonly random: Uint8Array;
  readonly sessionId: Uint8Array;
  readonly suite: number;
  readonly extensions: Extensions;
}
export const writeServerHello = (
  { random, sessionId, suite }: Omit<ServerHello, "extensions" | "version">,
  extensions: readonly Extension[],
): Message =>
  message(
    MESSAGE.serverHello,
    number(TLS12, 2),
    random,
    vector(1, sessionId),
    number(suite, 2),
    number(0, 1),
    writeExtensions(extensions),
  );
export function readServerHello(body: Uint8Array): ServerHello {
  const reader = new WireReader(body);
  const [version, random, sessionId, suite] = [reader.number(2), reader.bytes(32), reader.vector(1), reader.number(2)];
  if (reader.number(1) !== 0) throw new TlsFailure(ALERT.illegalParameter, "unsupported compression algorithm");
  const extensions = reader.isAtEnd ? new Map() : readExtensions(reader);
  reader.end();
  return { version, random, sessionId, suite, extensions };
}

/** What an issuer says now of a certificate (RFC 6066): the only kind there is, and its bytes. */
const OCSP = 1;
const statusBody = (status: Uint8Array): Uint8Array => together([number(OCSP, 1), vector(3, status)]);
export function readStatus(body: Uint8Array): Uint8Array {
  const reader = new WireReader(body);
  if (reader.number(1) !== OCSP) throw new TlsFailure(ALERT.decodeError, "bad extension");
  const status = reader.vector(3).slice();
  reader.end();
  return status;
}
export const writeStatus = (status: Uint8Array): Message => message(MESSAGE.certificateStatus, statusBody(status));
/** The wish for it, of whomever and with nothing further. */
export const STATUS_WISH: Extension = [EXTENSION.status, together([number(OCSP, 1), number(0, 4)])];

/** What only TLS 1.3 says beside the certificates. */
interface Beside {
  readonly context: Uint8Array;
  /** Of the first one. */
  readonly status: Uint8Array | undefined;
}
/** Certificates, the own one first. */
export function writeCertificates(chain: readonly Uint8Array[], beside?: Beside): Message {
  if (beside === undefined) return message(MESSAGE.certificate, vector(3, ...chain.map((one) => vector(3, one))));
  const { context, status } = beside;
  const furtherOf = (place: number): Extension[] =>
    place === 0 && status !== undefined ? [[EXTENSION.status, statusBody(status)]] : [];
  const parts = chain.flatMap((one, place) => [vector(3, one), writeExtensions(furtherOf(place))]);
  return message(MESSAGE.certificate, vector(1, context), vector(3, ...parts));
}
interface Shown {
  readonly chain: Uint8Array[];
  readonly status: Uint8Array | undefined;
}
export function readCertificates(body: Uint8Array, isBeside: boolean): Shown {
  const reader = new WireReader(body);
  if (isBeside) reader.vector(1);
  let status: Uint8Array | undefined;
  const chain = reader.inside(3).all((one) => {
    const certificate = one.vector(3).slice();
    const further = isBeside ? readExtensions(one).get(EXTENSION.status) : undefined;
    if (further !== undefined) status ??= readStatus(further);
    return certificate;
  });
  reader.end();
  return { chain, status };
}

export interface Signed {
  readonly scheme: number;
  readonly signature: Uint8Array;
}
export const writeSigned = ({ scheme, signature }: Signed): Uint8Array =>
  together([number(scheme, 2), vector(2, signature)]);
export const readSigned = (reader: WireReader): Signed => ({ scheme: reader.number(2), signature: reader.vector(2) });
