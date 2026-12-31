// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The server's side of TLS 1.3 after the client's hello. */
import { equalBytes } from "../cryptography/equal-bytes.js";
import type { Choice } from "./authentication.js";
import { checkProof, chooseCredential, hearClientChain, offeredSchemes, showCertificate } from "./authentication.js";
import type { Steps } from "./channel.js";
import { answers, chooseProtocol, hearHello, noSharedCipher, shared, sharedSuites, shownSession } from "./choices.js";
import type { Extension, KeyShare } from "./extensions.js";
import {
  numberList,
  readExtension,
  readNumbers,
  readServerName,
  readShare,
  writeExtensions,
  writeShare,
} from "./extensions.js";
import { TlsFailure } from "./failures.js";
import { shareIn } from "./groups.js";
import { Keys13, binderOf } from "./keys13.js";
import { giveTickets, hearMore13 } from "./later13.js";
import type { ClientHello, Message } from "./messages.js";
import { RETRY, message, readCertificates, writeServerHello } from "./messages.js";
import { ALERT, EXTENSION, MESSAGE, TLS13 } from "./numbers.js";
import { WITH_NEW_SECRET } from "./offer.js";
import type { Session } from "./sessions.js";
import type { State } from "./state.js";
import { waitFor } from "./state.js";
import type { Suite } from "./suites.js";
import { WireReader, number, vector } from "./wire.js";

const CHOSEN: Extension = [EXTENSION.versions, number(TLS13, 2)];

export function* answer13(state: State, first: ClientHello, firstMessage: Message): Steps {
  const { channel, settings } = state;
  const { hello, bytes, peerShare, suites } = yield* helloWithShare(state, first, firstMessage);
  const kept = keptSession(state, hello, bytes, suites);
  state.suite = suites.find((suite) => suite.number === kept?.session.suite) ?? suites[0]!;
  if (kept) state.resume(kept.session);
  channel.transcript.add(bytes);
  channel.transcript.start(state.suite.hash);
  channel.transcript.forget();

  // Before the certificate, which the program may still change when it hears of the protocols.
  chooseProtocol(state, hello);
  const choice = yield* choose(state, hello);
  const secret = sayHello(state, hello, peerShare, kept?.place);
  const keys = new Keys13(state, kept?.session.secret);
  keys.startHandshake(secret);
  keys.write();
  channel.say(message(MESSAGE.encryptedExtensions, writeExtensions(answers(state))));
  const asks = settings.asksForCertificate && !kept;
  if (asks) channel.say(request(state));
  if (choice) showCertificate(state, choice);
  state.sayFinished(keys.ownFinished());
  keys.prepareData();
  keys.writeData();
  keys.read(true);
  if (asks) yield* hearCertificate(state);
  yield* state.hearFinished(keys.peerFinished());
  const secretOf = keys.secretsForLater();
  keys.readData();
  state.open();
  // A ticket that was shown stays good, a session that the server keeps is used up. As in Node.
  const again = settings.usesTickets ? 0 : 1;
  giveTickets(state, secretOf, kept ? again : 2);
  yield* hearMore13(state, keys, secretOf);
}

/** The certificate, and how its key signs; none where both sides go on from an earlier connection. */
function* choose(state: State, { extensions }: ClientHello): Steps<Choice | undefined> {
  const { settings, isResumed, host } = state;
  const offered = offeredSchemes(extensions);
  if (!isResumed) {
    if (offered === undefined) throw new TlsFailure(ALERT.missingExtension, "missing sigalgs extension");
    yield* waitFor(host.certificateNeeded());
  }
  state.sharedSchemes = shared(settings.schemes, offered ?? [], settings.prefersOwn);
  if (isResumed) return undefined;
  const choice = chooseCredential(settings.credentials, TLS13, state.sharedSchemes);
  if (!choice) throw new TlsFailure(ALERT.handshakeFailure, "no suitable signature algorithm");
  return choice;
}

/** Answers the secret that both sides find. `place` is that of the session among those that the client named. */
function sayHello(
  state: State,
  { sessionId }: ClientHello,
  peerShare: KeyShare,
  place: number | undefined,
): Uint8Array {
  const { channel, serverRandom: random, suite } = state;
  const share = shareIn(peerShare.group);
  state.group = share.group;
  const secret = share.secretWith(peerShare.key);
  const extensions: Extension[] = [CHOSEN, [EXTENSION.keyShare, writeShare(share)]];
  if (place !== undefined) extensions.push([EXTENSION.sharedKey, number(place, 2)]);
  channel.say(writeServerHello({ random, sessionId, suite: suite.number }, extensions));
  if (sessionId.length > 0) channel.sayCipherChange();
  return secret;
}

interface HelloWithShare {
  readonly hello: ClientHello;
  readonly bytes: Uint8Array;
  readonly peerShare: KeyShare;
  /** Those that the server may still choose of. */
  readonly suites: readonly Suite[];
}
const sharesOf = ({ extensions }: ClientHello): KeyShare[] =>
  readExtension(extensions, EXTENSION.keyShare, (reader) => reader.inside(2).all(readShare)) ?? [];

/** Asks for another hello where the client sent no share in a group that the server can. */
function* helloWithShare(state: State, first: ClientHello, { bytes }: Message): Steps<HelloWithShare> {
  const { channel, settings } = state;
  const suites = sharedSuites(state, first, TLS13);
  const [suite] = suites;
  if (suite === undefined) throw noSharedCipher();
  const offered = readExtension(first.extensions, EXTENSION.groups, readNumbers);
  if (offered === undefined || !first.extensions.has(EXTENSION.keyShare))
    throw new TlsFailure(ALERT.missingExtension, "missing supported groups extension");
  const groups = shared(settings.groups, offered, settings.prefersOwn);
  const shares = sharesOf(first);
  const shareOf = (among: readonly KeyShare[], group: number) => among.find((share) => share.group === group);
  const ready = groups.find((group) => shareOf(shares, group));
  if (ready !== undefined) return { hello: first, bytes, peerShare: shareOf(shares, ready)!, suites };
  const [group] = groups;
  if (group === undefined) throw new TlsFailure(ALERT.handshakeFailure, "no suitable key share");
  channel.transcript.add(bytes);
  channel.transcript.replaceHello(suite.hash);
  const { sessionId } = first;
  channel.say(
    writeServerHello({ random: RETRY, sessionId, suite: suite.number }, [
      CHOSEN,
      [EXTENSION.keyShare, number(group, 2)],
    ]),
  );
  if (sessionId.length > 0) channel.sayCipherChange();
  const [message, hello] = yield* hearHello(state);
  const [peerShare, ...others] = sharesOf(hello);
  const isSame = equalBytes(hello.random, first.random) && hello.suites.includes(suite.number);
  if (readExtension(hello.extensions, EXTENSION.serverName, readServerName) !== state.serverName)
    throw new TlsFailure(ALERT.illegalParameter, "callback failed");
  if (!isSame || peerShare?.group !== group || others.length > 0)
    throw new TlsFailure(ALERT.illegalParameter, "bad key share");
  return { hello, bytes: message.bytes, peerShare, suites: [suite] };
}

interface Kept {
  readonly session: Session;
  readonly place: number;
}
/** The session that the hello proves to know, and its place among those that it names. */
function keptSession(
  state: State,
  { extensions }: ClientHello,
  bytes: Uint8Array,
  suites: readonly Suite[],
): Kept | undefined {
  const modes = readExtension(extensions, EXTENSION.sharedKeyModes, (reader) =>
    reader.inside(1).all((one) => one.number(1)),
  );
  const contents = extensions.get(EXTENSION.sharedKey);
  if (contents === undefined) return undefined;
  if (modes === undefined) throw new TlsFailure(ALERT.missingExtension, "bad extension");
  if ([...extensions.keys()].at(-1) !== EXTENSION.sharedKey)
    throw new TlsFailure(ALERT.illegalParameter, "bad extension");
  const reader = new WireReader(contents);
  const names = reader.inside(2).all((one) => {
    const name = one.vector(2);
    one.number(4);
    return name;
  });
  const listed = reader.vector(2);
  reader.end();
  const proofs = new WireReader(listed).all((one) => one.vector(1));
  if (proofs.length !== names.length) throw new TlsFailure(ALERT.illegalParameter, "bad extension");
  if (!modes.includes(WITH_NEW_SECRET)) return undefined;
  for (const [place, name] of names.entries()) {
    const session = shownSession(state, name, state.settings.usesTickets, TLS13);
    const suite = suites.find((one) => one.number === session?.suite);
    if (session === undefined || suite === undefined) continue;
    const proven = bytes.subarray(0, bytes.length - 2 - listed.length);
    const hash = state.channel.transcript.hashWith(suite.hash, proven);
    if (!equalBytes(binderOf(suite.hash, session.secret, hash), proofs[place]!))
      throw new TlsFailure(ALERT.decryptError, "binder does not verify");
    return { session, place };
  }
  return undefined;
}

function request({ settings }: State): Message {
  const { authorities, schemes } = settings;
  const extensions: Extension[] = [numberList(EXTENSION.schemes, schemes)];
  if (authorities.length > 0)
    extensions.push([EXTENSION.authorities, vector(2, ...authorities.map((name) => vector(2, name)))]);
  return message(MESSAGE.certificateRequest, vector(1), writeExtensions(extensions));
}
function* hearCertificate(state: State): Steps {
  const { body } = yield* state.channel.expect(MESSAGE.certificate);
  hearClientChain(state, readCertificates(body, true).chain, ALERT.certificateRequired);
  if (state.chain.length > 0) yield* checkProof(state);
}
