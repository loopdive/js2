// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What comes after the handshake of TLS 1.3: tickets for the next one, and new keys. */
import type { Steps } from "./channel.js";
import { readExtensions, writeExtensions } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import type { Keys13 } from "./keys13.js";
import { message } from "./messages.js";
import { fillRandomly } from "../cryptography/random.js";
import { ALERT, MESSAGE } from "./numbers.js";
import { writeTicket } from "./sessions.js";
import type { State } from "./state.js";
import { WireReader, number, vector } from "./wire.js";

/** Gives the secret of the connection that the ticket with this nonce starts. */
type SecretOf = (nonce: Uint8Array) => Uint8Array;
const NOTHING = new Uint8Array(0);

export function* hearMore13(state: State, keys: Keys13, secretOf: SecretOf): Steps {
  const { channel, isServer } = state;
  for (;;) {
    const { kind, body } = yield* channel.next();
    if (kind === MESSAGE.keyUpdate) updateKeys(body, keys);
    else if (kind === MESSAGE.ticket && !isServer) keepTicket(state, body, secretOf);
    else throw new TlsFailure(ALERT.unexpectedMessage, "unexpected message");
  }
}

function updateKeys(body: Uint8Array, keys: Keys13): void {
  const reader = new WireReader(body);
  const wish = reader.number(1);
  reader.end();
  if (wish > 1) throw new TlsFailure(ALERT.illegalParameter, "length mismatch");
  keys.updatePeer(wish === 1);
}

function keepTicket(state: State, body: Uint8Array, secretOf: SecretOf): void {
  const reader = new WireReader(body);
  const [lifetime, ageOffset] = [reader.number(4), reader.number(4)];
  const [nonce, ticket] = [reader.vector(1), reader.vector(2).slice()];
  readExtensions(reader);
  reader.end();
  if (ticket.length === 0) throw new TlsFailure(ALERT.decodeError, "length mismatch");
  state.session = state.sessionWith({
    secret: secretOf(nonce),
    isExtended: true,
    id: NOTHING,
    ticket,
    ageOffset,
    lifetime,
  });
  if (lifetime > 0) state.host.sessionMade(state.session);
}

/** Gives the client `count` tickets, or names of sessions that the server keeps itself. */
export function giveTickets(state: State, secretOf: SecretOf, count: number): void {
  const { settings, channel, host } = state;
  for (let index = 0; index < count; index++) {
    const nonce = number(index, 8);
    const [ageBytes, lifetime] = [fillRandomly(new Uint8Array(4)), settings.sessionLifetime];
    const id = settings.usesTickets ? NOTHING : fillRandomly(new Uint8Array(32));
    const ageOffset = new WireReader(ageBytes).number(4);
    const session = state.sessionWith({
      secret: secretOf(nonce),
      isExtended: true,
      id,
      ticket: NOTHING,
      ageOffset,
      lifetime,
    });
    if (!settings.usesTickets) host.sessionMade(session);
    const ticket = settings.usesTickets ? writeTicket(settings.ticketKeys, session) : id;
    channel.sayAside(
      message(MESSAGE.ticket, number(lifetime, 4), ageBytes, vector(1, nonce), vector(2, ticket), writeExtensions([])),
    );
  }
}
