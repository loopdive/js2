// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a server chooses of a client's hello, whatever the version. */
import { equalBytes } from "../cryptography/equal-bytes.js";
import type { Steps } from "./channel.js";
import type { Extension } from "./extensions.js";
import { protocolList, readExtension, readProtocols } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import type { ClientHello, Message } from "./messages.js";
import { readClientHello } from "./messages.js";
import { ALERT, EXTENSION, MESSAGE } from "./numbers.js";
import type { Session } from "./sessions.js";
import { isFresh, readTicket } from "./sessions.js";
import type { State } from "./state.js";
import type { Suite } from "./suites.js";
import { WireReader } from "./wire.js";

export function* hearHello({ channel }: State): Steps<[Message, ClientHello]> {
  const message = yield* channel.next();
  if (message.kind !== MESSAGE.clientHello) throw new TlsFailure(ALERT.unexpectedMessage, "unexpected message");
  return [message, readClientHello(message.body)];
}

/** What both `own` and `offered` hold, in the order that counts. */
export const shared = (own: readonly number[], offered: readonly number[], prefersOwn: boolean): number[] =>
  prefersOwn ? own.filter((one) => offered.includes(one)) : offered.filter((one) => own.includes(one));

/** The suites of `version` that both sides can, the best first. */
export function sharedSuites({ settings }: State, { suites }: ClientHello, version: number): Suite[] {
  const own = settings.suites.filter((suite) => suite.version === version);
  const numbers = own.map((suite) => suite.number);
  return shared(numbers, suites, settings.prefersOwn).map((one) => own.find((suite) => suite.number === one)!);
}

export const noSharedCipher = (): TlsFailure => new TlsFailure(ALERT.handshakeFailure, "no shared cipher");

/** The session that a client shows, where it is one of this server and still holds. */
export function shownSession(state: State, shown: Uint8Array, isTicket: boolean, version: number): Session | undefined {
  const { settings, host, serverName = "" } = state;
  const session = isTicket ? readTicket(settings.ticketKeys, shown) : host.sessionOf(shown);
  const isRight =
    session !== undefined &&
    session.version === version &&
    isFresh(session, host.now()) &&
    session.serverName === serverName &&
    equalBytes(session.context, settings.sessionContext);
  return isRight ? session : undefined;
}

export function chooseProtocol(state: State, { extensions }: ClientHello): void {
  const offered = readExtension(extensions, EXTENSION.protocols, readProtocols);
  const protocol = offered === undefined ? null : state.host.chooseProtocol(offered);
  if (protocol === undefined) throw new TlsFailure(ALERT.noProtocol, "no application protocol");
  if (protocol !== null) state.protocol = protocol;
}

/** What the server answers to the names of a hello. */
export function answers({ serverName, isResumed, protocol }: State): Extension[] {
  const answers: Extension[] = [];
  if (serverName !== undefined && !isResumed) answers.push([EXTENSION.serverName, new Uint8Array(0)]);
  if (protocol.length > 0) answers.push(protocolList([protocol]));
  return answers;
}
