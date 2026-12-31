// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The client's side up to the point where the version is known. */
import { equalBytes } from "../cryptography/equal-bytes.js";
import type { Steps } from "./channel.js";
import { finishClient12 } from "./client12.js";
import { finishClient13 } from "./client13.js";
import type { Extension } from "./extensions.js";
import { readExtension } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import { shareIn } from "./groups.js";
import type { Message, ServerHello } from "./messages.js";
import { FALLBACK, RETRY, readServerHello } from "./messages.js";
import { ALERT, EXTENSION, MESSAGE, TLS12, TLS13 } from "./numbers.js";
import { HOLDS, Offer, checkAnswer } from "./offer.js";
import type { State } from "./state.js";
import type { Suite } from "./suites.js";

export function* connect(state: State): Steps {
  const { channel } = state;
  if (state.settings.oldest > state.settings.newest)
    throw new TlsFailure(ALERT.internalError, "no protocols available");
  const offer = new Offer(state);
  channel.say(offer.hello());
  let [message, hello] = yield* serverHello(state);
  let promised: Suite | undefined;
  if (equalBytes(hello.random, RETRY)) {
    promised = offerAgain(state, offer, hello, message);
    [message, hello] = yield* serverHello(state);
    if (equalBytes(hello.random, RETRY)) throw new TlsFailure(ALERT.unexpectedMessage, "unexpected message");
  }
  const version = versionOf(hello);
  const { oldest, newest } = state.settings;
  if (version < oldest || version > newest) throw new TlsFailure(ALERT.protocolVersion, "unsupported protocol");
  if (newest === TLS13 && version < TLS13 && isFallback(hello.random))
    throw new TlsFailure(ALERT.illegalParameter, "inappropriate fallback");
  channel.version = version;
  state.serverRandom.set(hello.random);
  state.suite = suiteOf(offer, hello, version);
  if (promised !== undefined && state.suite !== promised)
    throw new TlsFailure(ALERT.illegalParameter, "wrong cipher returned");
  channel.transcript.add(message.bytes);
  channel.transcript.start(state.suite.hash);
  yield* version === TLS13 ? finishClient13(state, offer, hello) : finishClient12(state, offer, hello);
}

function* serverHello({ channel }: State): Steps<[Message, ServerHello]> {
  const message = yield* channel.next();
  if (message.kind !== MESSAGE.serverHello) throw new TlsFailure(ALERT.unexpectedMessage, "unexpected message");
  return [message, readServerHello(message.body)];
}
const versionOf = ({ extensions, version }: ServerHello): number =>
  readExtension(extensions, EXTENSION.versions, (reader) => reader.number(2)) ?? Math.min(version, TLS12);
/** The last byte says whether a server that can more took TLS 1.2 or something older. */
const isFallback = (random: Uint8Array): boolean => equalBytes(random.subarray(24, 31), FALLBACK.subarray(0, 7));

function suiteOf({ suites }: Offer, hello: ServerHello, version: number): Suite {
  const suite = suites.find((one) => one.number === hello.suite && one.version === version);
  if (suite === undefined) throw new TlsFailure(ALERT.illegalParameter, "wrong cipher returned");
  return suite;
}

/** The server wants a share in another group, or its cookie back. Answers the suite that it must stay with. */
function offerAgain({ channel, settings }: State, offer: Offer, hello: ServerHello, message: Message): Suite {
  if (offer.share === undefined || versionOf(hello) !== TLS13)
    throw new TlsFailure(ALERT.unexpectedMessage, "unexpected message");
  const suite = suiteOf(offer, hello, TLS13);
  checkAnswer(offer, hello.extensions, HOLDS.retry);
  offer.checkSessionId(hello);
  const group = readExtension(hello.extensions, EXTENSION.keyShare, (reader) => reader.number(2));
  const cookie = hello.extensions.get(EXTENSION.cookie);
  if (group === undefined ? cookie === undefined : group === offer.share.group || !settings.groups.includes(group))
    throw new TlsFailure(ALERT.illegalParameter, "bad key share");
  channel.version = TLS13;
  channel.transcript.replaceHello(suite.hash);
  channel.transcript.add(message.bytes);
  if (group !== undefined) offer.share = shareIn(group);
  if (offer.keptSuite?.hash !== suite.hash) offer.session = undefined;
  const added: Extension[] = cookie === undefined ? [] : [[EXTENSION.cookie, cookie]];
  channel.sayCipherChange();
  channel.say(offer.hello(added));
  return suite;
}
