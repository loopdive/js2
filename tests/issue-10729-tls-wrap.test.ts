// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What Node's files hear of the other side's certificates (`bindings/tls/wrap.js`), without a program around it. */
import type { KeyPairKeyObjectResult } from "node:crypto";
import { X509Certificate, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { KEYS, certificate, constraints, name } from "./helpers/certificates.js";
import { nodeBindings } from "./helpers/node-bindings.js";

const { internalBinding, settle, library } = nodeBindings();
Object.assign(library, {
  call: (action: () => void) => {
    action();
    return true;
  },
});
const { TLSWrap } = internalBinding("tls/wrap");
const { SecureContext } = internalBinding("tls/secure-context");
const { owner_symbol } = internalBinding("symbols");
const { kLastWriteErr, streamBaseState } = internalBinding("stream_wrap");
const [TLS12, TLS13] = [0x303, 0x304];

const pem = (one: Uint8Array): string => new X509Certificate(one).toString();
interface Own {
  readonly shown: readonly Uint8Array[];
  readonly keys: KeyPairKeyObjectResult;
  readonly trusted: readonly Uint8Array[];
}
function contextOf({ shown, keys, trusted }: Own, newest = TLS13) {
  const context = new SecureContext();
  context.init(null, TLS12, newest);
  context.setCert(Buffer.from(shown.map(pem).join("")));
  context.setKey(Buffer.from(keys.privateKey.export({ type: "pkcs8", format: "pem" })));
  for (const one of trusted) context.addCACert(Buffer.from(pem(one)));
  context.setSessionIdContext("tests");
  return context;
}

/** The stream below a side: it keeps what goes out until `link` takes it. */
const wire = () => ({
  fd: -1,
  out: [] as Uint8Array[],
  consume() {},
  unconsume() {},
  isGone: () => false,
  readStart: () => 0,
  readStop: () => 0,
  shutdown: () => 0,
  send(chunks: Uint8Array[]) {
    this.out.push(...chunks.map((chunk) => Uint8Array.from(chunk)));
    return 0;
  },
});
function sideOf(context: unknown, isServer: boolean, events: Record<string, (side: any) => void> = {}) {
  streamBaseState[kLastWriteErr] = 0;
  const below = wire();
  const side = new TLSWrap(below, context, isServer, false);
  return Object.assign(side, {
    [owner_symbol]: {},
    below,
    heard: [] as unknown[],
    sessions: [] as Uint8Array[],
    onhandshakestart() {},
    onhandshakedone: () => side.heard.push([side.isSessionReused(), side.verifyError()?.code]),
    onerror: (error: Error) => side.heard.push(error.message),
    onread() {},
    onnewsession(_id: Uint8Array, session: Uint8Array) {
      side.sessions.push(session);
      side.newSessionDone();
    },
    oncertcb({ servername }: { servername: string }) {
      events[servername]?.(side);
      side.certCbDone();
    },
  });
}
function link(...sides: [client: any, server: any]): void {
  for (const side of sides) side.start();
  for (let isBusy = true; isBusy; ) {
    settle();
    isBusy = false;
    for (const [index, { below }] of sides.entries())
      for (const bytes of below.out.splice(0)) {
        isBusy = true;
        sides[1 - index].onRead(bytes.length, bytes);
      }
  }
}

const [A, B, CLIENT] = [0, 1, 2].map(() => generateKeyPairSync("ec", { namedCurve: "prime256v1" })) as [
  KeyPairKeyObjectResult,
  KeyPairKeyObjectResult,
  KeyPairKeyObjectResult,
];
const nameOf = (text: string) => name(["CN", text]);
const authority = (keys: KeyPairKeyObjectResult, text: string) =>
  certificate({ keys, subject: nameOf(text), extensions: [constraints(true)] });
const [byA, byB] = [authority(A, "A"), authority(B, "B")];
const SERVER = certificate();

describe("#10729 what a server trusts", () => {
  it.each(
    [TLS12, TLS13].flatMap((version) => [
      [version, "A", A, "UNABLE_TO_VERIFY_LEAF_SIGNATURE"] as const,
      [version, "B", B, undefined] as const,
    ]),
  )("stays the same when a session goes on: %i, a client of %s", (version, issuer, signer, expected) => {
    const shown = [certificate({ keys: CLIENT, subject: nameOf("client"), issuer: nameOf(issuer), signer: signer.privateKey })]; // prettier-ignore
    const usual = contextOf({ shown: [SERVER], keys: KEYS, trusted: [byA] });
    const forName = contextOf({ shown: [SERVER], keys: KEYS, trusted: [byB] });
    let session: Uint8Array | undefined;
    const heard = [1, 2].map(() => {
      const server = sideOf(usual, true, { "b.example": (side) => (side.sni_context = forName) });
      server.setVerifyMode(true, false);
      server.enableCertCb();
      const client = sideOf(contextOf({ shown, keys: CLIENT, trusted: [SERVER] }, version), false);
      client.setServername("b.example");
      client.enableSessionCallbacks();
      if (session !== undefined) client.setSession(session);
      link(client, server);
      session = client.sessions.at(-1);
      return server.heard;
    });
    expect(heard).toEqual([[[false, expected]], [[true, expected]]]);
  });
});

describe("#10729 a certificate that cannot be read", () => {
  it.each([TLS12, TLS13])("ends the handshake, wherever it stands: %i", (version) => {
    const trusted = [SERVER];
    for (const isServer of [true, false]) {
      const [bad, good] = [0, 1].map(() => contextOf({ shown: [SERVER], keys: KEYS, trusted }, version));
      const settings = bad.settings();
      const [credential] = settings.credentials;
      const chain = [...credential.chain, Uint8Array.of(0x30, 1, 0)];
      bad.settings = () => ({ ...settings, credentials: [{ ...credential, chain }] });
      const [client, server] = [sideOf(isServer ? bad : good, false), sideOf(isServer ? good : bad, true)];
      server.setVerifyMode(true, true);
      link(client, server);
      expect((isServer ? server : client).heard).toEqual(["error:0A08000D:SSL routines::ASN1 lib"]);
    }
  });
});
