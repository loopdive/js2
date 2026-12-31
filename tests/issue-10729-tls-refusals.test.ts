// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a hostile other side says, and what each side of ours (`src/stdlib/tls-protocol/`) makes of that. */
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { publicPower } from "../src/stdlib/cryptography/rsa.js";
import type { Extension } from "../src/stdlib/tls-protocol/extensions.js";
import { Keys13 } from "../src/stdlib/tls-protocol/keys13.js";
import type { ServerHello } from "../src/stdlib/tls-protocol/messages.js";
import { FALLBACK, message, readServerHello, writeServerHello } from "../src/stdlib/tls-protocol/messages.js";
import { EXTENSION, MESSAGE, TLS12, TLS13 } from "../src/stdlib/tls-protocol/numbers.js";
import type { Credential, Host, Settings } from "../src/stdlib/tls-protocol/settings.js";
import { SUITES } from "../src/stdlib/tls-protocol/suites.js";
import { certificate } from "./helpers/certificates.js";
import { OurSide, converse, credentialOf, settingsWith } from "./helpers/tls-sides.js";

const [KEYS, OTHER] = [0, 1].map(() => generateKeyPairSync("ec", { namedCurve: "prime256v1" })) as [
  ReturnType<typeof generateKeyPairSync>,
  ReturnType<typeof generateKeyPairSync>,
];
const CHAIN = new Uint8Array(certificate({ keys: KEYS as never }));
const RIGHT = credentialOf(KEYS.privateKey as never, CHAIN);
/** The certificate of one key, and signatures of another one. */
const FORGED: Credential = { ...credentialOf(OTHER.privateKey as never), chain: [CHAIN] };

const only = (version: number): Partial<Settings> => ({ oldest: version, newest: version });
const side = (isServer: boolean, settings: Partial<Settings> = {}, host?: Partial<Host>): OurSide =>
  new OurSide(isServer, settingsWith({ credentials: [RIGHT], ...settings }), host);
const messagesOf = (sides: readonly OurSide[]) => sides.map(({ failure }) => failure?.message);

/** Changes the hello of the server on its way. */
const changingHello = (change: (hello: ServerHello) => [Partial<ServerHello>, Extension[]], which = 0) => {
  let seen = 0;
  return (bytes: Uint8Array, isClient: boolean): Uint8Array => {
    if (isClient || bytes[0] !== 22 || bytes[5] !== MESSAGE.serverHello || seen++ !== which) return bytes;
    const end = 9 + bytes[7]! * 256 + bytes[8]!;
    const hello = readServerHello(bytes.subarray(9, end));
    const [changes, extensions] = change(hello);
    const contents = Buffer.concat([writeServerHello({ ...hello, ...changes }, extensions).bytes, bytes.subarray(end)]);
    return Buffer.concat([bytes.subarray(0, 3), Buffer.from([contents.length >> 8, contents.length & 255]), contents]);
  };
};

const BOTH = [TLS12, TLS13].flatMap((version) => [true, false].map((isServer) => [version, isServer] as const));

describe("#10729 a side that lies", () => {
  it.each(BOTH)("signs with another key: %i, a server: %s", (version, isServer) => {
    const settings = { ...only(version), asksForCertificate: true, needsCertificate: true };
    const sides = [false, true].map((one) =>
      side(one, { ...settings, credentials: [one === isServer ? FORGED : RIGHT] }),
    ) as [OurSide, OurSide];
    converse(...sides);
    expect(messagesOf(sides)[isServer ? 0 : 1]).toBe("bad signature");
  });
  it.each(BOTH)("heard something else: %i, a server: %s", (version, isServer) => {
    const sides = [side(false, only(version)), side(true, only(version))] as const;
    const { state } = sides[isServer ? 1 : 0].connection;
    const { sayFinished } = state;
    state.sayFinished = (code) =>
      sayFinished.call(
        state,
        code.map((byte, at) => (at === 0 ? byte ^ 1 : byte)),
      );
    converse(...sides);
    expect(messagesOf(sides)[isServer ? 0 : 1]).toBe("digest check failed");
  });
  it.each([
    [TLS12, "decryption failed or bad record mac"],
    [TLS13, "binder does not verify"],
  ])("knows only the name of a session: %i", (version, reason) => {
    const first = side(false, only(version));
    converse(first, side(true, only(version)));
    const session = { ...first.sessions.at(-1)!, secret: new Uint8Array(32) };
    const sides = converse(side(false, { ...only(version), session }), side(true, only(version)));
    expect(messagesOf(sides)).toContain(reason);
  });
  it.each(BOTH)("shows a certificate that nobody can read: %i, a server: %s", (version, isServer) => {
    const settings = { ...only(version), asksForCertificate: true };
    const host = { chainCame: () => undefined };
    const sides = converse(side(false, settings, isServer ? host : {}), side(true, settings, isServer ? {} : host));
    expect(messagesOf(sides)[isServer ? 0 : 1]).toBe("ASN1 lib");
    expect(messagesOf(sides)[isServer ? 1 : 0]).toBe("ssl/tls alert bad certificate");
  });
});

describe("#10729 a server that does not keep to the rules", () => {
  const all = ({ extensions }: ServerHello): Extension[] => [...extensions];
  const reasonOf = (change: Parameters<typeof changingHello>[0], settings: Partial<Settings>, which = 0, own = {}) =>
    messagesOf(converse(side(false, { ...settings, ...own }), side(true, settings), changingHello(change, which)))[0];

  it("takes an older version than it can", () => {
    const random = new Uint8Array(32);
    random.set(FALLBACK, 24);
    expect(reasonOf((hello) => [{ random }, all(hello)], only(TLS12), 0, { newest: TLS13 })).toBe(
      "inappropriate fallback",
    );
  });
  it("does not know safe renegotiation", () => {
    const change = (hello: ServerHello): [Partial<ServerHello>, Extension[]] => [
      {},
      all(hello).filter(([kind]) => kind !== EXTENSION.renegotiation),
    ];
    expect(reasonOf(change, only(TLS12))).toBe("unsafe legacy renegotiation disabled");
  });
  it.each([
    ["nobody asked for", TLS13, EXTENSION.protocols, "unsolicited extension"],
    ["has no place there", TLS13, EXTENSION.groups, "bad extension"],
    ["nobody asked for", TLS12, EXTENSION.protocols, "unsolicited extension"],
    ["has no place there", TLS12, EXTENSION.schemes, "bad extension"],
  ])("says what %s: %i, %i", (_, version, kind, reason) => {
    expect(reasonOf((hello) => [{}, [...all(hello), [kind, new Uint8Array(0)]]], only(version))).toBe(reason);
  });
  it("takes another suite than it promised, or an older version", () => {
    const own = { groups: [29, 24] };
    const settings = { ...only(TLS13), groups: [24] };
    expect(reasonOf((hello) => [{ suite: 0x1301 }, all(hello)], settings, 1, own)).toBe("wrong cipher returned");
    const older = (hello: ServerHello): [Partial<ServerHello>, Extension[]] => [{ suite: 0xc02b, version: TLS12 }, []];
    expect(reasonOf(older, settings, 1, { ...own, oldest: TLS12 })).toBe("wrong cipher returned");
  });
  it("signs with a key that is not of the suite", () => {
    const suites = SUITES.filter(({ number }) => number === 0xc02f);
    const settings = { ...only(TLS12), suites, credentials: [{ ...RIGHT, signer: "rsa" as const }] };
    expect(messagesOf(converse(side(false, settings), side(true, settings)))[0]).toBe("wrong certificate type");
  });
});

describe("#10729 a server of ours", () => {
  it("stays with the suite that it promised, also where a session has another one", () => {
    const [aes, chacha] = [0x1301, 0x1303].map((number) => SUITES.find((suite) => suite.number === number)!);
    const first = side(false, { ...only(TLS13), suites: [chacha!] });
    const server = { ...only(TLS13), suites: [aes!, chacha!], groups: [24] };
    converse(first, side(true, server));
    const again = { ...only(TLS13), suites: [aes!, chacha!], groups: [29, 24], session: first.sessions.at(-1) };
    const [client] = converse(side(false, again), side(true, server));
    expect([client.failure, client.text, client.connection.state.suite.name]).toEqual([undefined, "data", aes!.name]);
  });
  it("refuses a client that tries again with an older version", () => {
    const mark = { ...SUITES.find(({ version }) => version === TLS12)!, number: 0x5600 };
    const sides = converse(side(false, { ...only(TLS12), suites: [...SUITES, mark] }), side(true));
    expect(messagesOf(sides)).toEqual(["tlsv1 alert inappropriate fallback", "inappropriate fallback"]);
  });
});

describe("#10729 what costs more to answer than to ask", () => {
  it("is not done for ever: another handshake of TLS 1.2", () => {
    const [client, server] = converse(side(false, only(TLS12)), side(true, only(TLS12)));
    for (let count = 0; count < 33; count++) server.connection.state.channel.sayAside(message(MESSAGE.helloRequest));
    let answers = 0;
    converse(client, server, (bytes, isClient) => {
      if (isClient) answers++;
      return isClient ? undefined : bytes;
    });
    expect([client.failure?.message, answers]).toEqual(["too many key updates", 33]);
  });

  /** Lets `asker` change its key and wish the same of the other side `count` times. */
  function updateKeys(asker: OurSide, keys: Keys13, count: number): void {
    const { channel } = asker.connection.state;
    const { sayAside } = channel;
    channel.sayAside = () => sayAside.call(channel, message(MESSAGE.keyUpdate, Uint8Array.of(1)));
    for (let index = 0; index < count; index++) {
      keys.updatePeer(true);
      channel.beforeData!();
      channel.beforeData = undefined;
    }
    channel.sayAside = sayAside;
  }
  function meet(): { client: OurSide; server: OurSide; keys: Keys13 } {
    const { readData } = Keys13.prototype;
    const all: Keys13[] = [];
    Keys13.prototype.readData = function (this: Keys13) {
      all.push(this);
      readData.call(this);
    };
    try {
      const [client, server] = converse(side(false, only(TLS13)), side(true, only(TLS13)));
      return { client, server, keys: all[0]! };
    } finally {
      Keys13.prototype.readData = readData;
    }
  }
  it("is done once: new keys in TLS 1.3", () => {
    const { client, server, keys } = meet();
    updateKeys(client, keys, 1);
    client.connection.send(Buffer.from(" under the next key"));
    let sent = 0;
    // The answer itself stands under the key of before, which this client has left already.
    const dropFirst = (bytes: Uint8Array, isClient: boolean) => (isClient || sent++ > 0 ? bytes : undefined);
    converse(client, server, dropFirst);
    expect([server.text, server.failure, sent]).toEqual(["data under the next key", undefined, 0]);
    server.connection.send(Buffer.from(" and back"));
    converse(client, server, dropFirst);
    expect([client.text, client.failure, sent]).toEqual(["data and back", undefined, 2]);
  });
  it("is not done for ever: new keys in TLS 1.3", () => {
    const { client, server, keys } = meet();
    updateKeys(client, keys, 33);
    converse(client, server);
    expect(server.failure?.message).toBe("too many key updates");
  });

  it("does not grow with the square: a message in many records", () => {
    const server = side(true);
    server.connection.start();
    const count = 60_000;
    const hello = [1, count >> 16, (count >> 8) & 255, count & 255];
    const start = performance.now();
    for (const byte of hello) server.connection.receive(Uint8Array.of(22, 3, 1, 0, 1, byte));
    for (let index = 0; index < count - 1; index++) server.connection.receive(Uint8Array.of(22, 3, 1, 0, 1, 0));
    server.connection.advance();
    expect(performance.now() - start).toBeLessThan(1000);
  });
  it("is refused: a key of RSA that takes minutes", () => {
    const long = (1n << 8192n) - 1n;
    expect(publicPower({ n: long, e: long - 2n }, new Uint8Array(1024).fill(7))).toBeUndefined();
    expect(publicPower({ n: (1n << 16385n) + 1n, e: 3n }, new Uint8Array(8).fill(7))).toBeUndefined();
    expect(publicPower({ n: long, e: 65537n }, new Uint8Array(1024).fill(7))).toHaveLength(1024);
  });
});
