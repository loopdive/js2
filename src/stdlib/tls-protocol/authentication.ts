// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How each side proves that a certificate is its own. */
import { together } from "../cryptography/blocks.js";
import { bytesOfText } from "../cryptography/number-bytes.js";
import type { Steps } from "./channel.js";
import type { Extensions } from "./extensions.js";
import { readExtension, readNumbers } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import { message, readSigned, writeCertificates, writeSigned } from "./messages.js";
import { ALERT, EXTENSION, MESSAGE, SCHEME, TLS13 } from "./numbers.js";
import type { Credential } from "./settings.js";
import type { State } from "./state.js";
import { WireReader } from "./wire.js";

export interface Choice {
  readonly credential: Credential;
  readonly scheme: number;
}

/** The best scheme that one of `credentials` can sign by; `schemes` are those that both sides know, the best first. */
export function chooseCredential(
  credentials: readonly Credential[],
  version: number,
  schemes: readonly number[],
): Choice | undefined {
  for (const scheme of schemes) {
    const credential = credentials.find((one) => one.schemesIn(version).includes(scheme));
    if (credential !== undefined) return { credential, scheme };
  }
  return undefined;
}

/** What the other side says it can check. */
export const offeredSchemes = (extensions: Extensions): number[] | undefined =>
  readExtension(extensions, EXTENSION.schemes, readNumbers);

/** For a client: answers the server's wish for a certificate, whose list of schemes is `offered`. */
export function chooseOwn(state: State, version: number, offered: readonly number[]): Choice | undefined {
  state.sharedSchemes = offered.filter((one) => state.settings.schemes.includes(one));
  return chooseCredential(state.settings.credentials, version, state.sharedSchemes);
}

const { ecdsaSha1, ecdsaP256Sha256, ecdsaP384Sha384, ecdsaP521Sha512, ed25519, ed448 } = SCHEME;
const OF_CURVES: readonly number[] = [ecdsaSha1, ecdsaP256Sha256, ecdsaP384Sha384, ecdsaP521Sha512, ed25519, ed448];
/** The type of the key that signs by `scheme`, as the suites of TLS 1.2 name it. */
export const signerOf = (scheme: number): Credential["signer"] => (OF_CURVES.includes(scheme) ? "ecdsa" : "rsa");

/** Answers the scheme by which the other side signed `bytes`. */
export function checkSigned(
  { host, chain, settings }: State,
  version: number,
  reader: WireReader,
  bytes: Uint8Array,
): number {
  const { scheme, signature } = readSigned(reader);
  reader.end();
  if (!settings.schemes.includes(scheme)) throw new TlsFailure(ALERT.illegalParameter, "wrong signature type");
  if (!host.verify(chain[0]!, version, scheme, bytes, signature))
    throw new TlsFailure(ALERT.decryptError, "bad signature");
  return scheme;
}

/** What a certificate's key signs in TLS 1.3: all that was said, and which side it is. */
const proofText = (isServer: boolean, hash: Uint8Array): Uint8Array =>
  together([
    new Uint8Array(64).fill(0x20),
    bytesOfText(`TLS 1.3, ${isServer ? "server" : "client"} CertificateVerify`),
    Uint8Array.of(0),
    hash,
  ]);

/** Shows the certificate of `choice` in TLS 1.3, or that there is none. */
export function showCertificate(state: State, choice: Choice | undefined): void {
  const { channel } = state;
  state.shown = choice?.credential.chain ?? [];
  const { status } = state.isServer && state.isStatusWanted ? state.settings : {};
  channel.say(writeCertificates(state.shown, { context: new Uint8Array(0), status }));
  if (choice === undefined) return;
  const bytes = proofText(state.isServer, channel.transcript.hash());
  const signature = choice.credential.sign(choice.scheme, bytes);
  channel.say(message(MESSAGE.certificateVerify, writeSigned({ scheme: choice.scheme, signature })));
}
/** Hears the proof for the first certificate of `state.chain` in TLS 1.3. */
export function* checkProof(state: State): Steps {
  const bytes = proofText(!state.isServer, state.channel.transcript.hash());
  const { body } = yield* state.channel.expect(MESSAGE.certificateVerify);
  checkSigned(state, TLS13, new WireReader(body), bytes);
}

/** For a server: what a client shows, which may be nothing where the server goes on without. */
export function hearClientChain(state: State, chain: readonly Uint8Array[], alert: number): void {
  if (chain.length > 0) state.showed(chain);
  else if (state.settings.needsCertificate) throw new TlsFailure(alert, "peer did not return a certificate");
}
