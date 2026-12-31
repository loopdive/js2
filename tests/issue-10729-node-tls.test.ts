// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** TLS of our own (`src/stdlib/tls-protocol/`) against OpenSSL in Node. */
import type { KeyPairKeyObjectResult } from "node:crypto";
import { X509Certificate, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import type { ConnectionOptions, TLSSocketOptions } from "node:tls";
import { TLSSocket, connect, createSecureContext } from "node:tls";
import { describe, expect, it } from "vitest";
import { TlsFailure } from "../src/stdlib/tls-protocol/failures.js";
import { GROUPS } from "../src/stdlib/tls-protocol/groups.js";
import { TLS12, TLS13 } from "../src/stdlib/tls-protocol/numbers.js";
import { readSession, writeSession } from "../src/stdlib/tls-protocol/sessions.js";
import type { Host, Settings } from "../src/stdlib/tls-protocol/settings.js";
import { SUITES } from "../src/stdlib/tls-protocol/suites.js";
import { certificate } from "./helpers/certificates.js";
import { OurSide, credentialOf, settingsWith } from "./helpers/tls-sides.js";

const pair = (keys: KeyPairKeyObjectResult) => {
  const own = certificate({ keys });
  return {
    credential: credentialOf(keys.privateKey, new Uint8Array(own)),
    cert: new X509Certificate(own).toString(),
    key: keys.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    own,
  };
};
const PAIRS = {
  rsa: pair(generateKeyPairSync("rsa", { modulusLength: 2048 })),
  p256: pair(generateKeyPairSync("ec", { namedCurve: "prime256v1" })),
  p384: pair(generateKeyPairSync("ec", { namedCurve: "secp384r1" })),
  p521: pair(generateKeyPairSync("ec", { namedCurve: "secp521r1" })),
  ed25519: pair(generateKeyPairSync("ed25519")),
};
type KeyKind = keyof typeof PAIRS;

interface Meeting {
  readonly ours: OurSide;
  readonly native: TLSSocket;
}
/** Lets our side meet Node's; `nativeIsServer` says who is who. */
function meet(
  nativeIsServer: boolean,
  settings: Partial<Settings>,
  options: ConnectionOptions & TLSSocketOptions = {},
  host: Partial<Host> = {},
): Meeting {
  const own = nativeIsServer ? settings : { credentials: [PAIRS.p256.credential], ...settings };
  const ours = new OurSide(!nativeIsServer, settingsWith(own), host);
  const { cert, key } = PAIRS.p256;
  const native = nativeIsServer
    ? new TLSSocket(ours, { isServer: true, cert, key, ...options } as TLSSocketOptions)
    : connect({ socket: ours, rejectUnauthorized: false, ...options });
  ours.act((connection) => connection.start());
  return { ours, native };
}
/** Both sides say something, more than one record holds, and end. */
async function talk({ ours, native }: Meeting) {
  const long = "a longer text ".repeat(3000);
  let heard = "";
  native.on("data", (bytes: Buffer) => (heard += bytes));
  native.on("error", () => {});
  await Promise.race([ours.ready, once(native, "close")]);
  expect(ours.failure).toBeUndefined();
  const known = {
    suite: native.getCipher()?.standardName,
    version: native.getProtocol(),
    certificate: native.getPeerX509Certificate()?.raw,
  };
  native.write("hello from OpenSSL");
  ours.act((connection) => {
    connection.send(Buffer.from("hello"));
    connection.send(Buffer.from(long));
    connection.close();
  });
  await once(native, "end");
  native.end();
  await once(native, "finish");
  await new Promise(setImmediate);
  expect([heard, ours.text, ours.failure]).toEqual([`hello${long}`, "hello from OpenSSL", undefined]);
  return known;
}
const versions = { [TLS12]: "TLSv1.2", [TLS13]: "TLSv1.3" } as const;
const only = (version: number): Partial<Settings> => ({ oldest: version, newest: version });
const SIDES = [
  ["client", true],
  ["server", false],
] as const;

describe.each(SIDES)("our %s", (_, nativeIsServer) => {
  it.each(SUITES.map((suite) => [suite.name, suite] as const))("speaks %s", async (_name, suite) => {
    const { credential, cert, key } = PAIRS[suite.signer === "rsa" ? "rsa" : "p256"];
    const settings = {
      ...only(suite.version),
      suites: [suite],
      ...(nativeIsServer ? {} : { credentials: [credential] }),
    };
    const both = meet(nativeIsServer, settings, nativeIsServer ? { cert, key } : {});
    const { suite: name, version } = await talk(both);
    expect([name, version]).toEqual([suite.standardName, versions[suite.version as 771]]);
  });

  it.each(
    [TLS12, TLS13].flatMap((version) =>
      GROUPS.map(({ number, names }) => [versions[version as 771], names[0]!, version, number] as const),
    ),
  )("finds a secret: %s with %s", async (_name, curve, version, group) => {
    const settings = { ...only(version), groups: [group] };
    await talk(
      meet(nativeIsServer, settings, {
        ecdhCurve: "X25519:prime256v1:X448:secp384r1:secp521r1",
        ...(nativeIsServer ? { cert: PAIRS.rsa.cert, key: PAIRS.rsa.key } : {}),
      }),
    );
  });
  it("goes on when the other side wants another group", async () => {
    const both = meet(
      nativeIsServer,
      { ...only(TLS13), groups: nativeIsServer ? [29, 24] : [24] },
      { ecdhCurve: nativeIsServer ? "secp384r1" : "X25519:secp384r1" },
    );
    await talk(both);
    expect(both.ours.connection.state.group).toBe(24);
  });

  it.each(
    [TLS12, TLS13].flatMap((version) =>
      (Object.keys(PAIRS) as KeyKind[]).map((kind) => [versions[version as 771], kind, version] as const),
    ),
  )("proves and checks a certificate of either side: %s with %s", async (_name, kind, version) => {
    const { credential, cert, key, own } = PAIRS[kind];
    const settings = { ...only(version), credentials: [credential], asksForCertificate: true, needsCertificate: true };
    const both = meet(nativeIsServer, settings, { cert, key, requestCert: true, rejectUnauthorized: false });
    const known = await talk(both);
    expect(both.ours.connection.state.chain.map((one) => Buffer.from(one))).toEqual([own]);
    expect(known.certificate).toEqual(own);
  });

  it.each([TLS12, TLS13])("knows what others bind to: %i", async (version) => {
    const both = meet(nativeIsServer, only(version));
    await Promise.all([both.ours.ready, once(both.native, nativeIsServer ? "secure" : "secureConnect")]);
    const { state } = both.ours.connection;
    const { native } = both;
    for (const context of [undefined, Buffer.from("context")])
      expect(Buffer.from(state.exportKeys(40, "a label", context))).toEqual(
        native.exportKeyingMaterial(40, "a label", context as never),
      );
    expect(Buffer.from(state.ownFinished)).toEqual(native.getPeerFinished());
    expect(Buffer.from(state.peerFinished)).toEqual(native.getFinished());
    both.native.destroy();
  });

  it.each([TLS12, TLS13])("tells the same secrets to a file of keys: %i", async (version) => {
    const both = meet(nativeIsServer, only(version));
    const lines: string[] = [];
    both.native.on("keylog", (line: Buffer) => lines.push(line.toString().trim()));
    await talk(both);
    expect(both.ours.lines.toSorted()).toEqual(lines.toSorted());
  });

  it.each([
    [["h2", "http/1.1"], "http/1.1"],
    [["x"], undefined],
  ])("agrees on a protocol: %j", async (offered, expected) => {
    const bytes = offered.map((text) => new Uint8Array(Buffer.from(text)));
    const choose = (all: readonly Uint8Array[]) => all.find((one) => Buffer.from(one).toString() === "http/1.1");
    const both = nativeIsServer
      ? meet(true, { protocols: bytes }, { ALPNProtocols: ["http/1.1"] })
      : meet(false, {}, { ALPNProtocols: offered }, { chooseProtocol: choose });
    if (expected !== undefined) {
      await talk(both);
      expect(Buffer.from(both.ours.connection.state.protocol).toString()).toBe(expected);
      return;
    }
    both.native.on("error", () => {});
    await new Promise((resolve) => both.native.on("close", resolve));
    const reason = nativeIsServer ? "tlsv1 alert no application protocol" : "no application protocol";
    expect(both.ours.failure?.message).toBe(reason);
  });

  it("names the server", async () => {
    const servername = "a.example";
    const names: unknown[] = [];
    const note: Host["helloCame"] = (_, name) => {
      names.push(name);
      return () => true;
    };
    const both = nativeIsServer
      ? meet(true, { serverName: servername }, {
          SNICallback: (name, done) => {
            names.push(name);
            done(null);
          },
        } as TLSSocketOptions)
      : meet(false, {}, { servername }, { helloCame: note });
    await talk(both);
    expect(names).toEqual([servername]);
  });

  it.each([
    [
      "an old version",
      "unsupported protocol",
      "tlsv1 alert protocol version",
      { ...only(TLS13) },
      { maxVersion: "TLSv1.2" },
    ],
    [
      "no common suite",
      "no shared cipher",
      "ssl/tls alert handshake failure",
      { ...only(TLS12), suites: SUITES.filter(({ number }) => number === 0xc02b) },
      { ciphers: "ECDHE-RSA-AES256-GCM-SHA384" },
    ],
  ] as const)("ends with the same reasons as OpenSSL: %s", async (_name, found, heard, settings, options) => {
    const both = meet(nativeIsServer, settings, options as ConnectionOptions);
    const [failure] = (await Promise.race([once(both.native, "error"), once(both.native, "_tlsError")])) as [
      Error & { reason: string },
    ];
    await new Promise(setImmediate);
    // The one that finds it says the reason, and the other one that it heard the alert.
    const reasons = [failure.reason, both.ours.failure?.message];
    expect(nativeIsServer ? reasons : reasons.reverse()).toEqual([found, heard]);
  });
});

/** Our client and our server without anything between them but `change`, which gets each piece of bytes. */
function converse(version: number, change: (bytes: Uint8Array, isClient: boolean) => Uint8Array): OurSide[] {
  const { credential } = PAIRS.p256;
  const settings = { ...only(version), credentials: [credential], asksForCertificate: true, needsCertificate: true };
  const sides = [new OurSide(false, settingsWith(settings)), new OurSide(true, settingsWith(settings))];
  const act = (side: OurSide, action: () => void) => {
    try {
      action();
    } catch (failure) {
      side.failure ??= failure as Error;
    }
  };
  for (const side of sides) act(side, () => side.connection.start());
  for (let isBusy = true; isBusy; ) {
    isBusy = false;
    for (const [index, side] of sides.entries())
      for (const bytes of side.connection.takeOutput()) {
        isBusy = true;
        const other = sides[1 - index]!;
        act(other, () => {
          other.connection.receive(change(bytes, index === 0));
          other.connection.advance();
        });
      }
    for (const side of sides)
      if (side.connection.state.isDone && !side.failure && side.said !== true) {
        side.said = true;
        side.connection.send(Buffer.from("data"));
        isBusy = true;
      }
  }
  return sides;
}
describe("bytes that someone changed", () => {
  it.each([TLS12, TLS13])("end the connection: %i", (version) => {
    const pieces: number[] = [];
    const right = converse(version, (bytes) => {
      pieces.push(bytes.length);
      return bytes;
    });
    expect(right.map(({ failure, text }) => [failure, text])).toEqual([
      [undefined, "data"],
      [undefined, "data"],
    ]);
    const wrong: string[] = [];
    for (const [piece, length] of pieces.entries())
      for (const at of new Set([0, 1, 3, 4, 5, 6, 9, 12, 40, 60, length >> 1, length - 20, length - 1])) {
        if (at < 0 || at >= length) continue;
        let place = 0;
        const sides = converse(version, (bytes) => {
          if (place++ !== piece) return bytes;
          const changed = bytes.slice();
          // Signatures are not all of the same length.
          changed[Math.min(at, bytes.length - 1)]! ^= 1;
          return changed;
        });
        const failures = sides.flatMap(({ failure }) => failure ?? []);
        if (failures.some((failure) => !(failure instanceof TlsFailure))) wrong.push(`${piece}, ${at}: ${failures}`);
        // Longer lengths make a side wait; no change may go through.
        if (failures.length === 0 && sides.every(({ text }) => text === "data"))
          wrong.push(`${piece} of ${length}, ${at}: unnoticed`);
      }
    expect(wrong).toEqual([]);
  });
});

describe("a session of before", () => {
  const VERSIONS = [TLS12, TLS13];
  it.each(VERSIONS)("our client goes on with one: %i", async (version) => {
    const { cert, key } = PAIRS.p256;
    const context = createSecureContext({ cert, key });
    const options = { secureContext: context } as TLSSocketOptions;
    const first = meet(true, only(version), options);
    await talk(first);
    const session = first.ours.sessions.at(-1)!;
    const kept = readSession(writeSession(session));
    expect(kept).toEqual(session);
    const again = meet(true, { ...only(version), session: kept }, options);
    const isReused = once(again.native, "secure").then(() => again.native.isSessionReused());
    await talk(again);
    expect([await isReused, again.ours.connection.state.isResumed]).toEqual([true, true]);
    expect(again.ours.connection.state.chain).toEqual(first.ours.connection.state.chain);
  });

  const FORMS = VERSIONS.flatMap((version) => [true, false].map((usesTickets) => [version, usesTickets] as const));
  it.each(FORMS)("our server goes on with one: %i, with tickets: %s", async (version, usesTickets) => {
    const settings = { ...only(version), usesTickets };
    const first = meet(false, settings);
    const session = once(first.native, "session");
    await talk(first);
    const [bytes] = (await session) as [Buffer];
    const sessionOf: Host["sessionOf"] = (id) => first.ours.sessions.find((one) => Buffer.from(one.id).equals(id));
    const again = meet(false, settings, { session: bytes }, { sessionOf });
    const isReused = once(again.native, "secureConnect").then(() => again.native.isSessionReused());
    await talk(again);
    expect(await isReused).toBe(true);
    for (const changes of [
      ...(usesTickets ? [{ ticketKeys: new Uint8Array(48).fill(8) }] : []),
      { sessionContext: Uint8Array.of(1) },
      { sessionLifetime: 300, asksForCertificate: true, needsCertificate: true },
    ]) {
      const { cert, key } = PAIRS.p256;
      const other = meet(false, { ...settings, ...changes }, { session: bytes, cert, key }, { sessionOf });
      await talk(other);
      expect(other.ours.connection.state.isResumed).toBe(false);
    }
  });
});
