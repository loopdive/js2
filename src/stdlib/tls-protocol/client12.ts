// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The client's side of TLS 1.2 after the server's hello. */
import { equalBytes } from "../cryptography/equal-bytes.js";
import { hashOf } from "../cryptography/hmac.js";
import { sha256 } from "../cryptography/sha256.js";
import { checkSigned, chooseOwn } from "./authentication.js";
import type { Choice } from "./authentication.js";
import type { Steps } from "./channel.js";
import type { KeyShare } from "./extensions.js";
import { readNumbers } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import { shareIn } from "./groups.js";
import { CURVE_BY_NAME, Keys12, badRenegotiation, masterOf, signedShare } from "./keys12.js";
import { refuseAnother } from "./later12.js";
import type { ServerHello } from "./messages.js";
import { message, readCertificates, readStatus, writeCertificates, writeSigned } from "./messages.js";
import { ALERT, EXTENSION, MESSAGE, TLS12 } from "./numbers.js";
import type { Offer } from "./offer.js";
import { heardProtocol } from "./offer.js";
import type { State } from "./state.js";
import { WireReader, vector } from "./wire.js";

export function* finishClient12(state: State, offer: Offer, hello: ServerHello): Steps {
  const { extensions, sessionId } = hello;
  const { session } = offer;
  heardProtocol(state, offer, extensions);
  const renegotiation = extensions.get(EXTENSION.renegotiation);
  if (renegotiation !== undefined && (renegotiation.length !== 1 || renegotiation[0] !== 0)) throw badRenegotiation();
  state.isStatusWanted = extensions.has(EXTENSION.status);
  const isExtended = extensions.has(EXTENSION.extendedSecret);
  const takesTicket = extensions.has(EXTENSION.ticket);
  const isKept = session?.version === TLS12 && session.id.length > 0 && equalBytes(session.id, sessionId);
  let keys: Keys12;
  if (isKept) {
    if (session.suite !== state.suite.number || session.isExtended !== isExtended)
      throw new TlsFailure(ALERT.illegalParameter, "wrong cipher returned");
    state.isResumed = true;
    state.chain = session.chain;
    state.session = session;
    keys = new Keys12(state, session.secret);
  } else keys = yield* exchange(state, isExtended);
  if (!isKept) keys.sayDone();
  if (takesTicket) yield* hearTicket(state, isExtended);
  else if (!isKept && sessionId.length > 0) keepSession(state, isExtended, sessionId, new Uint8Array(0), 0);
  yield* keys.hearDone();
  if (isKept) keys.sayDone();
  if (!isKept && state.session !== undefined) state.host.sessionMade(state.session);
  state.open();
  yield* refuseAnother(state);
}

function* exchange(state: State, isExtended: boolean): Steps<Keys12> {
  const { channel } = state;
  state.chain = readCertificates((yield* channel.expect(MESSAGE.certificate)).body, false).chain;
  if (state.chain.length === 0) throw new TlsFailure(ALERT.decodeError, "peer did not return a certificate");
  let told = yield* channel.expect(
    MESSAGE.serverKeyExchange,
    ...(state.isStatusWanted ? [MESSAGE.certificateStatus] : []),
  );
  let status: Uint8Array | undefined;
  if (told.kind === MESSAGE.certificateStatus) {
    status = readStatus(told.body);
    told = yield* channel.expect(MESSAGE.serverKeyExchange);
  }
  const { group, key } = readServerShare(state, told.body);
  let next = yield* channel.expect(MESSAGE.certificateRequest, MESSAGE.serverHelloDone);
  let choice: Choice | undefined;
  const isAsked = next.kind === MESSAGE.certificateRequest;
  if (isAsked) {
    choice = chooseOwn(state, TLS12, readRequest(next.body));
    next = yield* channel.expect(MESSAGE.serverHelloDone);
  }
  new WireReader(next.body).end();
  if (state.settings.asksForStatus) state.host.statusCame(status);
  const share = shareIn(group);
  state.group = group;
  if (isAsked) {
    state.shown = choice?.credential.chain ?? [];
    channel.say(writeCertificates(state.shown));
  }
  channel.say(message(MESSAGE.clientKeyExchange, vector(1, share.key)));
  const keys = new Keys12(state, masterOf(state, share.secretWith(key), isExtended));
  if (choice !== undefined) {
    const signature = choice.credential.sign(choice.scheme, channel.transcript.all());
    channel.say(message(MESSAGE.certificateVerify, writeSigned({ scheme: choice.scheme, signature })));
  }
  channel.transcript.forget();
  return keys;
}
function readServerShare(state: State, body: Uint8Array): KeyShare {
  const reader = new WireReader(body);
  const kind = reader.number(1);
  const [group, key] = [reader.number(2), reader.vector(1)];
  if (kind !== CURVE_BY_NAME || !state.settings.groups.includes(group))
    throw new TlsFailure(ALERT.illegalParameter, "bad key share");
  checkSigned(state, TLS12, reader, signedShare(state, body.subarray(0, 4 + key.length)));
  return { group, key };
}

/** The schemes that the server can check. */
function readRequest(body: Uint8Array): number[] {
  const reader = new WireReader(body);
  reader.vector(1);
  const schemes = readNumbers(reader);
  reader.vector(2);
  reader.end();
  return schemes;
}

function* hearTicket(state: State, isExtended: boolean): Steps {
  const reader = new WireReader((yield* state.channel.expect(MESSAGE.ticket)).body);
  const [lifetime, ticket] = [reader.number(4), reader.vector(2).slice()];
  reader.end();
  // The server knows the session by its ticket; this tells the client whether it took that.
  if (ticket.length > 0) keepSession(state, isExtended, hashOf(sha256, ticket), ticket, lifetime);
}

/** Where a server does not say how long a session may be used. */
const LIFETIME = 7200;
function keepSession(state: State, isExtended: boolean, id: Uint8Array, ticket: Uint8Array, lifetime: number): void {
  state.session = state.sessionWith({
    secret: state.exportSecret,
    isExtended,
    id,
    ticket,
    ageOffset: 0,
    lifetime: lifetime || LIFETIME,
  });
}
