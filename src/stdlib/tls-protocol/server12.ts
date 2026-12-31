// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The server's side of TLS 1.2 after the client's hello. */
import { together } from "../cryptography/blocks.js";
import { fillRandomly } from "../cryptography/random.js";
import type { Choice } from "./authentication.js";
import { checkSigned, chooseCredential, demandCertificate, offeredSchemes } from "./authentication.js";
import type { Steps } from "./channel.js";
import { answers, chooseProtocol, noSharedCipher, shared, sharedSuites, shownSession } from "./choices.js";
import type { Extension } from "./extensions.js";
import { readExtension, readNumbers } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import { shareIn } from "./groups.js";
import { CURVE_BY_NAME, Keys12, badRenegotiation, masterOf, signedShare } from "./keys12.js";
import { refuseAnother } from "./later12.js";
import type { ClientHello, Message } from "./messages.js";
import {
  message,
  readCertificates,
  writeCertificates,
  writeServerHello,
  writeSigned,
  writeStatus,
} from "./messages.js";
import { ALERT, EXTENSION, MESSAGE, TLS12 } from "./numbers.js";
import type { Session } from "./sessions.js";
import { writeTicket } from "./sessions.js";
import type { State } from "./state.js";
import { waitFor } from "./state.js";
import type { Suite } from "./suites.js";
import { WireReader, number, numbers, vector } from "./wire.js";

const NOTHING = new Uint8Array(0);
/** Stands among the suites and says that the client knows safe renegotiation. */
const KNOWS_RENEGOTIATION = 0x00ff;

export function* answer12(state: State, hello: ClientHello, { bytes }: Message): Steps {
  const { channel, settings } = state;
  const { extensions } = hello;
  const isExtended = extensions.has(EXTENSION.extendedSecret);
  const suites = sharedSuites(state, hello, TLS12);
  const session = keptSession(state, hello, suites, isExtended);
  if (session !== undefined) {
    state.suite = suites.find(({ number }) => number === session.suite)!;
    state.isResumed = true;
    state.chain = session.chain;
    start(state, bytes);
    sayHello(state, hello, hello.sessionId, isExtended, false);
    const keys = new Keys12(state, session.secret);
    channel.transcript.forget();
    keys.sayDone();
    yield* keys.hearDone();
  } else {
    yield* waitFor(state.host.certificateNeeded());
    const [choice, group] = choose(state, hello, suites);
    start(state, bytes);
    const givesTicket = settings.usesTickets && extensions.has(EXTENSION.ticket);
    const id = givesTicket ? NOTHING : fillRandomly(new Uint8Array(32));
    sayHello(state, hello, id, isExtended, givesTicket);
    const keys = yield* exchange(state, choice, group, isExtended);
    yield* keys.hearDone();
    const made = state.sessionWith({
      secret: state.exportSecret,
      isExtended,
      id,
      ticket: NOTHING,
      ageOffset: 0,
      lifetime: settings.sessionLifetime,
    });
    state.session = made;
    if (givesTicket) channel.say(ticket(state, made));
    else state.host.sessionMade(made);
    keys.sayDone();
  }
  state.open();
  yield* refuseAnother(state);
}

function start({ channel, suite }: State, hello: Uint8Array): void {
  channel.transcript.add(hello);
  channel.transcript.start(suite.hash);
}

function keptSession(
  state: State,
  { extensions, sessionId }: ClientHello,
  suites: readonly Suite[],
  isExtended: boolean,
): Session | undefined {
  const ticket = state.settings.usesTickets ? extensions.get(EXTENSION.ticket) : undefined;
  const isTicket = ticket !== undefined && ticket.length > 0;
  if (!isTicket && sessionId.length === 0) return undefined;
  const session = shownSession(state, isTicket ? ticket : sessionId, isTicket, TLS12);
  if (session === undefined || !suites.some(({ number }) => number === session.suite)) return undefined;
  if (session.isExtended && !isExtended) throw new TlsFailure(ALERT.handshakeFailure, "inappropriate fallback");
  return session.isExtended === isExtended ? session : undefined;
}

/** The first suite for which there is a certificate that the client can check; sets it. */
function choose(state: State, { extensions }: ClientHello, suites: readonly Suite[]): [Choice, group: number] {
  const { settings } = state;
  state.sharedSchemes = shared(settings.schemes, offeredSchemes(extensions) ?? [], settings.prefersOwn);
  const offered = readExtension(extensions, EXTENSION.groups, readNumbers) ?? settings.groups;
  const [group] = shared(settings.groups, offered, settings.prefersOwn);
  if (group === undefined) throw noSharedCipher();
  for (const suite of suites) {
    const fitting = settings.credentials.filter(
      ({ signer, group }) => signer === suite.signer && (group === undefined || offered.includes(group)),
    );
    const choice = chooseCredential(fitting, TLS12, state.sharedSchemes);
    if (choice === undefined) continue;
    state.suite = suite;
    return [choice, group];
  }
  throw noSharedCipher();
}

function sayHello(
  state: State,
  hello: ClientHello,
  sessionId: Uint8Array,
  isExtended: boolean,
  givesTicket: boolean,
): void {
  const { extensions, suites } = hello;
  chooseProtocol(state, hello);
  const own = answers(state);
  const renegotiation = extensions.get(EXTENSION.renegotiation);
  // This is the first handshake, so there is nothing to tell of one before.
  if (renegotiation !== undefined && (renegotiation.length !== 1 || renegotiation[0] !== 0)) throw badRenegotiation();
  if (renegotiation !== undefined || suites.includes(KNOWS_RENEGOTIATION))
    own.push([EXTENSION.renegotiation, vector(1)]);
  if (isExtended) own.push([EXTENSION.extendedSecret, NOTHING]);
  if (state.isStatusWanted && !state.isResumed && state.settings.status) own.push([EXTENSION.status, NOTHING]);
  if (givesTicket) own.push([EXTENSION.ticket, NOTHING]);
  if (extensions.has(EXTENSION.pointFormats) && !state.isResumed)
    own.push([EXTENSION.pointFormats, vector(1, number(0, 1))]);
  state.channel.say(writeServerHello({ random: state.serverRandom, sessionId, suite: state.suite.number }, own));
}

function* exchange(state: State, choice: Choice, group: number, isExtended: boolean): Steps<Keys12> {
  const { channel, settings } = state;
  const { credential, scheme } = choice;
  const share = shareIn(group);
  state.group = group;
  state.shown = credential.chain;
  const words = together([number(CURVE_BY_NAME, 1), number(group, 2), vector(1, share.key)]);
  const signature = credential.sign(scheme, signedShare(state, words));
  const { status } = state.isStatusWanted ? settings : {};
  channel.say(
    writeCertificates(credential.chain),
    ...(status ? [writeStatus(status)] : []),
    message(MESSAGE.serverKeyExchange, words, writeSigned({ scheme, signature })),
    ...(settings.asksForCertificate ? [request(state)] : []),
    message(MESSAGE.serverHelloDone),
  );
  if (settings.asksForCertificate) {
    state.chain = readCertificates((yield* channel.expect(MESSAGE.certificate)).body, false).chain;
    demandCertificate(state, ALERT.handshakeFailure);
  }
  const reader = new WireReader((yield* channel.expect(MESSAGE.clientKeyExchange)).body);
  const key = reader.vector(1);
  reader.end();
  const keys = new Keys12(state, masterOf(state, share.secretWith(key), isExtended));
  if (state.chain.length > 0) {
    const said = channel.transcript.all();
    const { body } = yield* channel.expect(MESSAGE.certificateVerify);
    checkSigned(state, TLS12, new WireReader(body), said);
  }
  channel.transcript.forget();
  return keys;
}

/** The types of keys that a client's certificate may have: RSA and curves. */
const KEY_TYPES = Uint8Array.of(1, 64);
const request = ({ settings: { schemes, authorities } }: State): Message =>
  message(
    MESSAGE.certificateRequest,
    vector(1, KEY_TYPES),
    vector(2, ...numbers(schemes, 2)),
    vector(2, ...authorities.map((name) => vector(2, name))),
  );

const ticket = ({ settings }: State, session: Session): Message =>
  message(MESSAGE.ticket, number(session.lifetime, 4), vector(2, writeTicket(settings.ticketKeys, session)));
