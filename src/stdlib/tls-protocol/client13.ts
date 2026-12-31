// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The client's side of TLS 1.3 after the server's hello. */
import { checkProof, chooseOwn, offeredSchemes, showCertificate } from "./authentication.js";
import type { Steps } from "./channel.js";
import { readExtension, readExtensions, readShare } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import { Keys13 } from "./keys13.js";
import { hearMore13 } from "./later13.js";
import type { ServerHello } from "./messages.js";
import { readCertificates } from "./messages.js";
import { ALERT, EXTENSION, MESSAGE, TLS13 } from "./numbers.js";
import type { Offer } from "./offer.js";
import { HOLDS, checkAnswer, heardProtocol } from "./offer.js";
import type { Session } from "./sessions.js";
import type { State } from "./state.js";
import { WireReader } from "./wire.js";

export function* finishClient13(state: State, offer: Offer, hello: ServerHello): Steps {
  const { channel } = state;
  offer.checkSessionId(hello);
  checkAnswer(offer, hello.extensions, HOLDS.hello13);
  const session = resumed(state, offer, hello);
  const share = readExtension(hello.extensions, EXTENSION.keyShare, readShare);
  if (share?.group !== offer.share!.group) throw new TlsFailure(ALERT.illegalParameter, "bad key share");
  state.group = share.group;
  channel.transcript.forget();
  const keys = new Keys13(state, session?.secret);
  keys.startHandshake(offer.share!.secretWith(share.key));
  keys.read();
  const { body } = yield* channel.expect(MESSAGE.encryptedExtensions);
  const reader = new WireReader(body);
  const extensions = readExtensions(reader);
  reader.end();
  checkAnswer(offer, extensions, HOLDS.encrypted);
  heardProtocol(state, extensions);
  let asked: number[] | undefined;
  if (session === undefined) asked = yield* hearCertificate(state);
  yield* state.hearFinished(keys.peerFinished());
  keys.prepareData();
  channel.sayCipherChange();
  keys.write();
  if (asked !== undefined) showCertificate(state, chooseOwn(state, TLS13, asked));
  state.sayFinished(keys.ownFinished());
  const secretOf = keys.secretsForLater();
  keys.writeData();
  keys.readData();
  state.open();
  yield* hearMore13(state, keys, secretOf);
}

/** The kept session, where the server took it. */
function resumed(state: State, { session, keptSuite }: Offer, { extensions }: ServerHello): Session | undefined {
  const place = readExtension(extensions, EXTENSION.sharedKey, (reader) => reader.number(2));
  if (place === undefined) return undefined;
  if (place !== 0 || session?.version !== TLS13) throw new TlsFailure(ALERT.illegalParameter, "bad extension");
  // The secret is one for that hash.
  if (keptSuite!.hash !== state.suite.hash)
    throw new TlsFailure(ALERT.illegalParameter, "ciphersuite digest has changed");
  state.resume(session);
  return session;
}

/** The server's certificate, and which schemes it takes for one of the client's, where it asks for that. */
function* hearCertificate(state: State): Steps<number[] | undefined> {
  const { channel } = state;
  let asked: number[] | undefined;
  let message = yield* channel.expect(MESSAGE.certificateRequest, MESSAGE.certificate);
  if (message.kind === MESSAGE.certificateRequest) {
    const reader = new WireReader(message.body);
    reader.vector(1);
    asked = offeredSchemes(readExtensions(reader));
    if (asked === undefined) throw new TlsFailure(ALERT.missingExtension, "missing sigalgs extension");
    reader.end();
    message = yield* channel.expect(MESSAGE.certificate);
  }
  const { chain, status } = readCertificates(message.body, true);
  if (chain.length === 0) throw new TlsFailure(ALERT.decodeError, "peer did not return a certificate");
  state.showed(chain);
  yield* checkProof(state);
  if (state.settings.asksForStatus) state.host.statusCame(status);
  return asked;
}
