// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The messages of a handshake as bytes, and back. */
import { together } from "../cryptography/blocks.js";
import { hashOf } from "../cryptography/hmac.js";
import { bytesOfText } from "../cryptography/number-bytes.js";
import { sha256 } from "../cryptography/sha256.js";
import type { Extension, Extensions } from "./extensions.js";
import { readExtensions, writeExtensions } from "./extensions.js";
import { MESSAGE, TLS12 } from "./numbers.js";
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
  reader.number(1);
  const extensions = reader.isAtEnd ? new Map() : readExtensions(reader);
  reader.end();
  return { version, random, sessionId, suite, extensions };
}

/** Certificates, the own one first. TLS 1.3 says beside each what else is known of it. */
export const writeCertificates = (chain: readonly Uint8Array[], context?: Uint8Array): Message =>
  context === undefined
    ? message(MESSAGE.certificate, vector(3, ...chain.map((one) => vector(3, one))))
    : message(
        MESSAGE.certificate,
        vector(1, context),
        vector(3, ...chain.flatMap((one) => [vector(3, one), number(0, 2)])),
      );
export function readCertificates(body: Uint8Array, hasContext: boolean): Uint8Array[] {
  const reader = new WireReader(body);
  if (hasContext) reader.vector(1);
  const chain = reader.inside(3).all((one) => {
    const certificate = one.vector(3);
    if (hasContext) one.vector(2);
    return certificate.slice();
  });
  reader.end();
  return chain;
}

export interface Signed {
  readonly scheme: number;
  readonly signature: Uint8Array;
}
export const writeSigned = ({ scheme, signature }: Signed): Uint8Array =>
  together([number(scheme, 2), vector(2, signature)]);
export const readSigned = (reader: WireReader): Signed => ({ scheme: reader.number(2), signature: reader.vector(2) });
