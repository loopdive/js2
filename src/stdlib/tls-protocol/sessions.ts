// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What both sides keep of a connection, so that the next one needs no certificate. */
import { Aes } from "../cryptography/aes.js";
import { together } from "../cryptography/blocks.js";
import { equalBytes } from "../cryptography/equal-bytes.js";
import { gcm } from "../cryptography/gcm.js";
import { expanded } from "../cryptography/hkdf.js";
import { bytesOfText } from "../cryptography/number-bytes.js";
import { fillRandomly } from "../cryptography/random.js";
import { sha256 } from "../cryptography/sha256.js";
import { NONCE, TAG } from "./protection.js";
import { WireReader, number, vector } from "./wire.js";

export interface Session {
  readonly version: number;
  /** The number of the suite. */
  readonly suite: number;
  /** What the keys of the next connection come from. */
  readonly secret: Uint8Array;
  /** Whether that secret is bound to all that was said (RFC 7627). */
  readonly isExtended: boolean;
  /** By which a server finds it, before TLS 1.3. */
  readonly id: Uint8Array;
  /** What the server gave the client to show; empty in the server's own copy. */
  readonly ticket: Uint8Array;
  /** Hides from others how old the ticket is. */
  readonly ageOffset: number;
  /** In seconds. */
  readonly lifetime: number;
  /** In milliseconds since 1970. */
  readonly madeAt: number;
  readonly serverName: string;
  readonly protocol: Uint8Array;
  /** What the server calls the group of connections that may share it. */
  readonly context: Uint8Array;
  /** The other side's certificates. */
  readonly chain: readonly Uint8Array[];
  /** What the program said of them; the next connection asks no more. */
  readonly verdict: string;
}

/** OpenSSL's form begins with it too, by which programs tell a session. */
const FORM = 0x30;

export const writeSession = (session: Session): Uint8Array<ArrayBuffer> =>
  together([
    number(FORM, 1),
    number(session.version, 2),
    number(session.suite, 2),
    number(session.isExtended ? 1 : 0, 1),
    number(session.ageOffset, 4),
    number(session.lifetime, 4),
    number(session.madeAt, 6),
    vector(1, session.secret),
    vector(1, session.id),
    vector(2, session.ticket),
    vector(2, bytesOfText(session.serverName)),
    vector(1, session.protocol),
    vector(1, session.context),
    vector(3, ...session.chain.map((one) => vector(3, one))),
    vector(1, bytesOfText(session.verdict)),
  ]);

/** Throws where `bytes` are none that `writeSession` wrote. */
export function readSession(bytes: Uint8Array): Session {
  const reader = new WireReader(bytes);
  if (reader.number(1) !== FORM) throw new Error("no session");
  const session = {
    version: reader.number(2),
    suite: reader.number(2),
    isExtended: reader.number(1) === 1,
    ageOffset: reader.number(4),
    lifetime: reader.number(4),
    madeAt: reader.number(6),
    secret: reader.vector(1),
    id: reader.vector(1),
    ticket: reader.vector(2),
    serverName: String.fromCharCode(...reader.vector(2)),
    protocol: reader.vector(1),
    context: reader.vector(1),
    chain: reader.inside(3).all((one) => one.vector(3)),
    verdict: String.fromCharCode(...reader.vector(1)),
  };
  reader.end();
  return session;
}

export const isFresh = ({ madeAt, lifetime }: Session, now: number): boolean =>
  now >= madeAt && now < madeAt + 1000 * lifetime;

const NAME = 16;
/** A ticket stands behind a length of two bytes. */
const LONGEST_TICKET = 0xffff;
/** The key under which a server hides its sessions in tickets, from the 48 bytes that servers may share. */
const cipherOf = (keys: Uint8Array): Aes =>
  new Aes(expanded(sha256, keys.subarray(NAME), bytesOfText("js2 tls ticket"), 32));

/** The session as a ticket that only a server with the same `keys` can read; empty where it is too long for one. */
export function writeTicket(keys: Uint8Array, session: Session): Uint8Array {
  const [name, nonce, bytes] = [keys.subarray(0, NAME), fillRandomly(new Uint8Array(NONCE)), writeSession(session)];
  const stream = gcm(cipherOf(keys), true, nonce);
  stream.addData(name);
  stream.turn(bytes);
  const ticket = together([name, nonce, bytes, stream.tag()]);
  return ticket.length > LONGEST_TICKET ? new Uint8Array(0) : ticket;
}
/** The session in `ticket`, or undefined where it is no ticket under `keys`. */
export function readTicket(keys: Uint8Array, ticket: Uint8Array): Session | undefined {
  const name = keys.subarray(0, NAME);
  if (ticket.length < NAME + NONCE + TAG || !equalBytes(ticket.subarray(0, NAME), name)) return undefined;
  const bytes = ticket.slice(NAME + NONCE, -TAG);
  const stream = gcm(cipherOf(keys), false, ticket.subarray(NAME, NAME + NONCE));
  stream.addData(name);
  stream.turn(bytes);
  return equalBytes(stream.tag(), ticket.subarray(-TAG)) ? readSession(bytes) : undefined;
}
