// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whom a TLS connection trusts (`src/stdlib/certificates/chain.ts`), against OpenSSL in Node. */
import type { KeyObject, KeyPairKeyObjectResult } from "node:crypto";
import { X509Certificate, generateKeyPairSync } from "node:crypto";
import { duplexPair } from "node:stream";
import { TLSSocket, connect, createSecureContext } from "node:tls";
import { describe, expect, it } from "vitest";
import * as make from "./helpers/certificates.js";
import { nodeBindings } from "./helpers/node-bindings.js";

const { certificate, constraints, furtherUsage, host, keyUsage, name, nameConstraints } = make;
const { internalBinding } = nodeBindings();
const { TrustStore, verify } = internalBinding("crypto/certificate-trust");
const { readCertificate } = internalBinding("certificates/certificate");
const { readRevocationList } = internalBinding("certificates/revocation");

const pem = (label: string, bytes: Buffer): string =>
  `-----BEGIN ${label}-----\n${bytes
    .toString("base64")
    .match(/.{1,64}/g)!
    .join("\n")}\n-----END ${label}-----\n`;

interface Case {
  /** What the other side shows, its own certificate first, and the key of that. */
  readonly shown: readonly Buffer[];
  readonly key?: KeyObject;
  readonly trusted: readonly Buffer[];
  readonly revocations?: readonly Buffer[];
  readonly allowsPartial?: boolean;
  /** Whether the other side is a client. */
  readonly isClient?: boolean;
}

function ours({ shown, trusted, revocations = [], allowsPartial = false, isClient = false }: Case): string | undefined {
  const store = new TrustStore();
  for (const one of trusted) store.add(readCertificate(new Uint8Array(one)));
  const lists = revocations.map((one) => readRevocationList(new Uint8Array(one)));
  const chain = shown.map((one) => readCertificate(new Uint8Array(one)));
  return verify(chain, { store, revocations: lists, allowsPartial, leastStrength: 112, isForServer: !isClient })
    .failure;
}

async function theirs({ shown, key = make.KEYS.privateKey, trusted, revocations, allowsPartial, isClient }: Case) {
  const asShower = {
    cert: shown.map((one) => pem("CERTIFICATE", one)).join(""),
    key: key.export({ type: "pkcs8", format: "pem" }) as string,
    ciphers: "DEFAULT@SECLEVEL=0",
  };
  const asReader = {
    ca: trusted.map((one) => pem("CERTIFICATE", one)),
    ...(revocations && { crl: revocations.map((one) => pem("X509 CRL", one)) }),
    allowPartialTrustChain: allowsPartial,
  };
  const [near, far] = duplexPair();
  const plain = { cert: certificate(), key: asShower.key, ciphers: asShower.ciphers };
  const server = new TLSSocket(far, {
    isServer: true,
    requestCert: isClient === true,
    rejectUnauthorized: false,
    secureContext: createSecureContext(
      isClient ? { ...asReader, cert: pem("CERTIFICATE", certificate()), key: make.KEYS.privateKey.export({ type: "pkcs8", format: "pem" }), ciphers: plain.ciphers.replace("0", "2") } : asShower, // prettier-ignore
    ),
  });
  const client = connect({
    socket: near,
    rejectUnauthorized: false,
    secureContext: createSecureContext(isClient ? { ...asShower, ca: [] } : asReader),
  });
  const reader = isClient ? server : client;
  try {
    await new Promise((resolve, reject) => {
      for (const side of [server, client]) side.on("error", reject);
      if (isClient) server.on("data", resolve);
      else client.on("secureConnect", resolve);
      client.end("data");
    });
    const error = (reader as unknown as { ssl: { verifyError(): NodeJS.ErrnoException | null } }).ssl.verifyError();
    return error?.code;
  } finally {
    server.destroy();
    client.destroy();
  }
}

/** What both say; ours may say more where OpenSSL's code has no name in Node. */
async function expectSame(given: Case, code: string | undefined): Promise<void> {
  const [own, native] = [ours(given), await theirs(given)];
  expect(native === "UNSPECIFIED" ? "UNSPECIFIED" : own).toBe(native);
  expect(own).toBe(code);
}

const pair = (): KeyPairKeyObjectResult => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const [ROOT, MIDDLE, OTHER] = [pair(), pair(), pair()];
const [rootName, middleName] = [name(["CN", "root"]), name(["CN", "middle"])];
type Changes = Partial<Parameters<typeof certificate>[0]>;
const root = (changes: Changes = {}) =>
  certificate({ keys: ROOT, subject: rootName, extensions: [constraints(true)], ...changes });
const middle = (changes: Changes = {}) =>
  certificate({
    keys: MIDDLE,
    subject: middleName,
    issuer: rootName,
    signer: ROOT.privateKey,
    extensions: [constraints(true)],
    ...changes,
  });
const leaf = (changes: Changes = {}) =>
  certificate({ issuer: middleName, signer: MIDDLE.privateKey, serial: 7, ...changes });
const [PAST, FUTURE] = [{ from: "100101000000Z", to: "110101000000Z" }, { from: "20900101000000Z" }];
const SERVER = "1.3.6.1.5.5.7.3.1";
const CLIENT = "1.3.6.1.5.5.7.3.2";
const UNKNOWN = "1.2.3.4";

const chainWith = (changes: { leaf?: Changes; middle?: Changes; root?: Changes }): Case => ({
  shown: [leaf(changes.leaf), middle(changes.middle)],
  trusted: [root(changes.root)],
});

describe("#10729 a chain of certificates", () => {
  const rsa = (modulusLength: number) => generateKeyPairSync("rsa", { modulusLength });
  const small = rsa(1024);
  const [own, single] = [certificate(), leaf()];
  it.each<[string, Case, string | undefined]>([
    ["leads to a root", chainWith({}), undefined],
    ["with the root in it", { shown: [leaf(), middle(), root()], trusted: [root()] }, undefined],
    ["in any order", { shown: [leaf(), root(), certificate(), middle()], trusted: [root()] }, undefined],
    ["is short", { shown: [leaf({ issuer: rootName, signer: ROOT.privateKey })], trusted: [root()] }, undefined],
    ["trusted itself", { shown: [own], trusted: [own] }, undefined],
    ["without the one between", { shown: [leaf()], trusted: [root()] }, "UNABLE_TO_VERIFY_LEAF_SIGNATURE"],
    ["the one between is trusted", { shown: [leaf()], trusted: [middle()] }, "UNABLE_TO_GET_ISSUER_CERT"],
    ["and may be", { shown: [leaf()], trusted: [middle()], allowsPartial: true }, undefined],
    ["the leaf may be trusted", { shown: [single], trusted: [single], allowsPartial: true }, undefined],
    ["an unknown root", { shown: [leaf(), middle(), root()], trusted: [certificate()] }, "SELF_SIGNED_CERT_IN_CHAIN"],
    ["no root", { shown: [leaf(), middle()], trusted: [certificate()] }, "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"],
    ["signed by itself", { shown: [certificate()], trusted: [root()] }, "DEPTH_ZERO_SELF_SIGNED_CERT"],
    ["another root of that name", { shown: [leaf(), middle()], trusted: [root({ keys: OTHER })] }, "CERT_SIGNATURE_FAILURE"], // prettier-ignore
    ["shows a root of that name", { shown: [leaf(), middle(), root({ serial: 9 })], trusted: [root()] }, undefined],
    ["is only a root of that name", { shown: [root({ keys: OTHER })], key: OTHER.privateKey, trusted: [root()] }, "DEPTH_ZERO_SELF_SIGNED_CERT"], // prettier-ignore
    ["with a wrong signature", chainWith({ leaf: { signer: OTHER.privateKey } }), "CERT_SIGNATURE_FAILURE"],
    ["with one above", chainWith({ middle: { signer: OTHER.privateKey } }), "CERT_SIGNATURE_FAILURE"],
    ["has expired", chainWith({ leaf: PAST }), "CERT_HAS_EXPIRED"],
    ["is not valid yet", chainWith({ leaf: FUTURE }), "CERT_NOT_YET_VALID"],
    ["the one between has expired", chainWith({ middle: PAST }), "CERT_HAS_EXPIRED"],
    ["the root has expired", chainWith({ root: PAST }), "CERT_HAS_EXPIRED"],
    ["no issuer", chainWith({ middle: { extensions: [constraints(false)] } }), "INVALID_PURPOSE"],
    ["does not say that it is one", chainWith({ middle: { extensions: [] } }), "INVALID_PURPOSE"],
    ["only may", chainWith({ middle: { extensions: [keyUsage(0x04)] } }), "INVALID_CA"],
    ["the root does not say that it is one", chainWith({ root: { extensions: [] } }), "INVALID_PURPOSE"],
    ["an old root does not", chainWith({ root: { extensions: [], version: 1 } }), undefined],
    ["a root that only may", chainWith({ root: { extensions: [keyUsage(0x04)] } }), undefined],
    ["may not issue", chainWith({ middle: { extensions: [constraints(true), keyUsage(0x80)] } }), "UNABLE_TO_VERIFY_LEAF_SIGNATURE"], // prettier-ignore
    ["the root may not", chainWith({ root: { extensions: [constraints(true), keyUsage(0x80)] } }), "KEYUSAGE_NO_CERTSIGN"], // prettier-ignore
    ["none below", chainWith({ middle: { extensions: [constraints(true, 0)] } }), undefined],
    ["none between", chainWith({ root: { extensions: [constraints(true, 0)] } }), "PATH_LENGTH_EXCEEDED"],
    ["one between", chainWith({ root: { extensions: [constraints(true, 1)] } }), undefined],
    ["for servers", chainWith({ leaf: { extensions: [furtherUsage(SERVER)] } }), undefined],
    ["for clients", chainWith({ leaf: { extensions: [furtherUsage(CLIENT)] } }), "INVALID_PURPOSE"],
    ["the issuer is for clients", chainWith({ middle: { extensions: [constraints(true), furtherUsage(CLIENT)] } }), "INVALID_PURPOSE"], // prettier-ignore
    ["for a client that is one", { ...chainWith({ leaf: { extensions: [furtherUsage(CLIENT)] } }), isClient: true }, undefined], // prettier-ignore
    ["for a client that is none", { ...chainWith({ leaf: { extensions: [furtherUsage(SERVER)] } }), isClient: true }, "INVALID_PURPOSE"], // prettier-ignore
    ["a critical extension", chainWith({ leaf: { extensions: [make.extension(UNKNOWN, make.name(), true)] } }), "UNHANDLED_CRITICAL_EXTENSION"], // prettier-ignore
    ["one above", chainWith({ middle: { extensions: [constraints(true), make.extension(UNKNOWN, make.name(), true)] } }), "UNHANDLED_CRITICAL_EXTENSION"], // prettier-ignore
    ["one that is not critical", chainWith({ leaf: { extensions: [make.extension(UNKNOWN, make.name())] } }), undefined], // prettier-ignore
    ["a small key", { shown: [certificate({ keys: small })], key: small.privateKey, trusted: [certificate({ keys: small })] }, "EE_KEY_TOO_SMALL"], // prettier-ignore
    ["a small key above", { shown: [leaf({ signer: small.privateKey }), middle({ keys: small })], trusted: [root()] }, "CA_KEY_TOO_SMALL"], // prettier-ignore
    ["SHA-1", chainWith({ leaf: { signsWithSha1: true } }), "CA_MD_TOO_WEAK"],
    ["SHA-1 in the root", chainWith({ root: { signsWithSha1: true } }), undefined],
  ])("%s", (_, given, code) => expectSame(given, code));

  const [HOSTS, MAILBOXES] = [name(["CN", "a.example"]), name(["CN", "me"])];
  const below = (constraint: Uint8Array, extensions: readonly Uint8Array[], subject = MAILBOXES) =>
    chainWith({ middle: { extensions: [constraints(true), constraint] }, leaf: { subject, extensions } });
  const names = (...given: Uint8Array[]) => [make.alternativeNames(...given)];
  const [permitted, excluded] = ["PERMITTED_VIOLATION", "EXCLUDED_VIOLATION"];
  it.each<[string, Case, string | undefined]>([
    ["a host", below(nameConstraints([host("example")]), names(host("a.example"))), undefined],
    ["the same host", below(nameConstraints([host("a.example")]), names(host("A.example"))), undefined],
    ["only like it", below(nameConstraints([host("example")]), names(host("an-example"))), permitted],
    ["one of two hosts", below(nameConstraints([host("example")]), names(host("a.example"), host("b.test"))), permitted], // prettier-ignore
    ["a forbidden host", below(nameConstraints([], [host("example")]), names(host("a.example"))), excluded],
    ["below a dot", below(nameConstraints([host(".example")]), names(host("a.example"))), undefined],
    ["the subject", below(nameConstraints([host("test")]), [], HOSTS), permitted],
    ["the subject is no host", below(nameConstraints([host("test")]), []), undefined],
    ["the subject beside a host", below(nameConstraints([host("test")]), names(host("a.test")), HOSTS), undefined],
    ["an address", below(nameConstraints([make.address(10, 0, 0, 0, 255, 0, 0, 0)]), names(make.address(10, 1, 2, 3))), undefined], // prettier-ignore
    ["another address", below(nameConstraints([make.address(10, 0, 0, 0, 255, 0, 0, 0)]), names(make.address(11, 1, 2, 3))), permitted], // prettier-ignore
    ["a mailbox", below(nameConstraints([make.mailbox("example")]), names(make.mailbox("me@example"))), undefined],
    ["a mailbox at a host below", below(nameConstraints([make.mailbox("example")]), names(make.mailbox("me@a.example"))), permitted], // prettier-ignore
    ["one mailbox", below(nameConstraints([make.mailbox("you@example")]), names(make.mailbox("me@example"))), permitted], // prettier-ignore
    ["a place", below(nameConstraints([make.place(".example")]), names(make.place("https://a.example/b"))), undefined],
    ["another place", below(nameConstraints([make.place("example")]), names(make.place("https://a.example/b"))), permitted], // prettier-ignore
    ["a directory", below(nameConstraints([make.directory(MAILBOXES)]), []), undefined],
    ["another directory", below(nameConstraints([make.directory(HOSTS)]), []), permitted],
    ["any directory is forbidden", below(nameConstraints([], [make.directory(name())]), []), excluded],
    ["other kinds do not count", below(nameConstraints([host("example")]), names(make.address(1, 2, 3, 4))), undefined],
  ])("names below an issuer: %s", (_, given, code) => expectSame(given, code));

  const list = (signer: KeyPairKeyObjectResult, issuer: Uint8Array, changes = {}) =>
    make.revocationList({ issuer, signer: signer.privateKey, ...changes });
  const [rootList, middleList] = [list(ROOT, rootName), list(MIDDLE, middleName)];
  it.each<[string, readonly Buffer[], string | undefined]>([
    ["nothing taken back", [rootList, middleList], undefined],
    ["the certificate", [rootList, list(MIDDLE, middleName, { serials: [3, 7] })], "CERT_REVOKED"],
    ["its issuer", [list(ROOT, rootName, { serials: [1] }), middleList], "CERT_REVOKED"],
    ["no list", [rootList], "UNABLE_TO_GET_CRL"],
    ["an old list", [rootList, list(MIDDLE, middleName, PAST)], "CRL_HAS_EXPIRED"],
    ["a list for later", [rootList, list(MIDDLE, middleName, FUTURE)], "CRL_NOT_YET_VALID"],
    ["a list by another", [rootList, list(OTHER, middleName)], "CRL_SIGNATURE_FAILURE"],
  ])("lists of what was taken back: %s", (_, revocations, code) => expectSame({ ...chainWith({}), revocations }, code));

  it("does not follow a chain without end, or compare names for minutes", () => {
    const nameAt = (index: number) => name(["CN", `issuer ${index}`]);
    const hosts = Array.from({ length: 900 }, (_, index) => host(`h${index}.example`));
    const extensions = [constraints(true), nameConstraints(hosts), make.alternativeNames(...hosts)];
    const chainOf = (length: number, more: Uint8Array[]): Case => ({
      shown: Array.from({ length }, (_, index) =>
        certificate({
          keys: OTHER,
          signer: OTHER.privateKey,
          subject: nameAt(index),
          issuer: nameAt(index + 1),
          extensions: more,
        }),
      ),
      trusted: [],
    });
    expect(ours(chainOf(25, [constraints(true)]))).toBe("CERT_CHAIN_TOO_LONG");
    const start = performance.now();
    expect(ours(chainOf(8, extensions))).toBe("UNSPECIFIED");
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it("reads what Node reads", () => {
    const theirs = new X509Certificate(leaf({ extensions: [make.nameConstraints([host("a")])] }));
    expect(readCertificate(new Uint8Array(theirs.raw)).critical).toEqual(["2.5.29.30"]);
  });
});
