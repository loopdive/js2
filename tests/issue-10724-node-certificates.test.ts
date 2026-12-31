// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10724: certificates in Node's `crypto`, against the OpenSSL of the Node that runs the tests.
import * as native from "node:crypto";
import { describe, expect, it } from "vitest";

import { shippedFiles } from "../src/node-library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";
import { bits, identifier, nothing, part, sequence } from "../src/stdlib/cryptography/der.js";
import * as make from "./helpers/certificates.js";
import { nodeBindings } from "./helpers/node-bindings.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const crypto = nodeBindings().internalBinding("crypto");
const [Certificate] = crypto.createX509CertificateClass((Native: unknown) => [Native, Native]);
const text = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, "utf8"));

/** What `read` answers, or what it throws. */
const answer = (read: () => unknown): unknown => {
  try {
    return read();
  } catch (error) {
    const { name, code, message } = error as NodeJS.ErrnoException;
    return `${name} ${code} ${message}`;
  }
};

const MEMBERS = {
  ...{ subject: "subject", issuer: "issuer", subjectAltName: "subjectAltName", infoAccess: "infoAccess" },
  ...{ validFrom: "validFrom", validTo: "validTo", validFromDate: "validFromDate", validToDate: "validToDate" },
  ...{ fingerprint: "fingerprint", fingerprint256: "fingerprint256", fingerprint512: "fingerprint512" },
  ...{ keyUsage: "keyUsage", serialNumber: "serialNumber", raw: "raw", ca: "checkCA" },
};

/** Both read the certificate, and tell the same of it. */
function expectSame(bytes: Buffer): { ours: any; theirs: native.X509Certificate } {
  const theirs = new native.X509Certificate(bytes);
  const ours = new Certificate(bytes);
  for (const [member, method] of Object.entries(MEMBERS))
    expect([member, answer(() => ours[method]())]).toEqual([member, answer(() => Reflect.get(theirs, member))]);
  expect(ours.pem()).toBe(theirs.toString());
  const { issuerCertificate: _, infoAccess, ...legacy } = theirs.toLegacyObject() as unknown as Record<string, unknown>;
  const { infoAccess: ownAccess, ...own } = ours.toLegacy();
  expect({ ...own }).toEqual(legacy);
  // Node's own file takes the lines apart.
  expect(ownAccess === undefined).toBe(infoAccess === undefined);
  return { ours, theirs };
}

const { alternativeNames, certificate, host, mailbox, name } = make;

describe("#10724 a certificate", () => {
  const key = (type: string, options?: object) =>
    (native.generateKeyPairSync as Function)(type, options) as native.KeyPairKeyObjectResult;

  it.each<[string, native.KeyPairKeyObjectResult]>([
    ["RSA", key("rsa", { modulusLength: 1024 })],
    ["P-384", key("ec", { namedCurve: "secp384r1" })],
    ["Ed25519", key("ed25519")],
    ["Ed448", key("ed448")],
  ])("of a key of %s tells its key, and who signed it", (_, keys) => {
    const { ours, theirs } = expectSame(certificate({ keys }));
    const [own, stranger] = [ours.publicKey(), new Certificate(certificate()).publicKey()];
    expect(own.export(crypto.kKeyFormatPEM, crypto.kKeyEncodingSPKI)).toBe(
      theirs.publicKey.export({ format: "pem", type: "spki" }),
    );
    expect([ours.verify(own), ours.verify(stranger)]).toEqual([true, false]);
    const secret = new crypto.KeyObjectHandle();
    const document = keys.privateKey.export({ format: "pem", type: "pkcs8" });
    secret.init(crypto.kKeyTypePrivate, document, crypto.kKeyFormatPEM, null, null, null);
    expect([ours.checkPrivateKey(secret), new Certificate(certificate()).checkPrivateKey(secret)]).toEqual([
      true,
      false,
    ]);
    const changed = certificate({ keys });
    changed[changed.length - 1]! ^= 1;
    expect(new Certificate(changed).verify(own)).toBe(false);
  });

  it.each<[string, Uint8Array]>([
    ["several of one kind", name(["OU", "a"], ["OU", "b"], ["OU", "c"], ["CN", "d"])],
    ["what separates", name(["CN", 'a,b+c"d\\e<f>g;h=i'], ["O", " ends "], ["OU", "#number"], ["C", " "])],
    ["controls", name(["CN", "a\nb\tc\x7f"], ["O", "nul\0inside"])],
    ["letters beyond ASCII", name(["CN", "Ádám"], ["O", "東京"], ["OU", "😀"])],
    ["two bytes for a letter", name(["CN", part(0x1e, Uint8Array.of(0, 65, 0x67, 0x71))])],
    ["four bytes for a letter", name(["CN", part(0x1c, Uint8Array.of(0, 1, 0xf6, 0))])],
    ["Latin-1", name(["CN", part(0x14, Uint8Array.of(0xe4, 0xf6))])],
    ["an unknown kind", name(["1.2.3.4.5", "x"], ["0.9.2342.19200300.100.1.25", "example"])],
  ])("tells a name with %s", (_, subject) => {
    expectSame(certificate({ subject, issuer: name(["CN", "issuer"]) }));
  });

  it.each<[string, Uint8Array[]]>([
    ["hosts and addresses", [host("a.example"), make.address(8, 8, 4, 4), make.address(...Array(15).fill(0), 1)]],
    ["an address of five bytes", [make.address(1, 2, 3, 4, 5)]],
    ["a comma", [host("a.example, DNS:evil.example")]],
    ["quotation marks", [host('a"b'), mailbox("a\\b@c"), make.place("http://a/'x'")]],
    ["controls", [host("a\0b"), host("a\nb"), make.place("ü")]],
    ["a directory", [make.directory(name(["C", "DE"], ["O", "Ä, B"], ["CN", "x+y"]))]],
    ["a directory of an unknown kind", [make.directory(name(["1.2.3.4", "x"]))]],
    ["an identifier", [make.registered("1.3.9999.12.34")]],
    ["a mailbox of UTF-8", [make.other("1.3.6.1.5.5.7.8.9", part(0x0c, text("ä@b.example")))]],
    ["a principal", [make.other("1.3.6.1.4.1.311.20.2.3", part(0x0c, text("a, b")))]],
    ["a service", [make.other("1.3.6.1.5.5.7.8.7", part(0x16, text("_x.example")))]],
    ["another kind", [make.other("1.2.3.4", part(0x0c, text("x")))]],
    ["another kind of text", [make.other("1.3.6.1.5.5.7.8.9", part(0x16, text("x")))]],
  ])("tells other names with %s", (_, names) => {
    expectSame(certificate({ extensions: [alternativeNames(...names)] }));
  });

  it.each<[string, make.Wanted]>([
    ["a long number", { serial: 2n ** 159n + 5n }],
    ["the number 0", { serial: 0 }],
    ["years with two digits", { from: "500101000000Z", to: "491231235959Z" }],
    ["a day that is none", { from: "250230000000Z" }],
    ["uses", { extensions: [make.furtherUsage("1.3.6.1.5.5.7.3.1", "1.3.6.1.5.5.7.3.2", "2.999.1")] }],
    ["the word of an issuer", { extensions: [make.constraints(true, 0)] }],
    ["the word of an issuer that must not sign", { extensions: [make.constraints(true), make.keyUsage(0x80)] }],
    ["the word of an issuer that may sign", { extensions: [make.constraints(true), make.keyUsage(0x04)] }],
    ["the word of none", { extensions: [make.constraints(false)] }],
  ])("tells %s", (_, wanted) => {
    expectSame(certificate(wanted));
  });

  // Node 25.9 ends itself on some of these, and answers others with nothing or another error; so they are the answers of Node 24.22.
  it("tells what Node 25.9 cannot", () => {
    const keys = key("ec", { namedCurve: "secp256k1" });
    const curve = new Certificate(certificate({ keys }));
    expect(curve.toLegacy()).toMatchObject({ bits: 256, asn1Curve: "secp256k1", nistCurve: undefined });
    expect(curve.verify(curve.publicKey())).toBe(true);
    const noText = name(["CN", part(0x03, Uint8Array.of(0, 65, 66))], ["O", part(0x30, Uint8Array.of(5, 0))]);
    const strange = new Certificate(certificate({ subject: noText }));
    expect([strange.subject(), { ...strange.toLegacy().subject }]).toEqual(["CN=AB\nO=0\\02\\05\\00", {}]);
    expect(new Certificate(certificate({ subject: name() })).subject()).toBe("");
    expect(new Certificate(certificate({ to: "20250101250000Z" })).validToDate()).toEqual(new Date(NaN));
    for (const names of [[], [part(0x89, text("x"))]]) {
      const wrong = new Certificate(certificate({ extensions: [alternativeNames(...names)] }));
      expect(() => wrong.subjectAltName()).toThrow("Failed to format subject alternative name");
    }
  });

  const refusal = (bytes: Uint8Array): unknown => answer(() => new Certificate(bytes) && "read");
  it("is one, and nothing else is", () => {
    const bytes = certificate();
    const pem = new native.X509Certificate(bytes).toString();
    const theirs = (given: Uint8Array) => answer(() => new native.X509Certificate(given) && "read");
    const given = [
      ...[bytes, text(pem), text(`before\n${pem}after`), text(pem.replaceAll("CERTIFICATE", "X509 CERTIFICATE"))],
      ...[Buffer.concat([bytes, Buffer.from([1])]), text(pem.replaceAll("CERTIFICATE", "TRUSTED CERTIFICATE"))],
      ...[bytes.subarray(0, -1), text(""), text("nonsense"), text(pem.replaceAll("CERTIFICATE", "PUBLIC KEY"))],
      ...[certificate({ subject: name(["CN", part(0x02, Uint8Array.of(65))]) })],
    ];
    expect(given.map((one) => refusal(one) === "read")).toEqual(given.map((one) => theirs(one) === "read"));
    expect(refusal(text("nonsense"))).toBe(theirs(text("nonsense")));
    expect([crypto.isX509Certificate(new Certificate(bytes)), crypto.isX509Certificate({})]).toEqual([true, false]);
  });
});

describe("#10724 a certificate is for", () => {
  const FLAGS = [
    ...[{}, { subject: "always" }, { subject: "never" }, { wildcards: false }, { partialWildcards: false }],
    ...[{ multiLabelWildcards: true }, { singleLabelSubdomains: true }],
  ] as const;
  const BITS = [0, 0x01, 0x20, 0x02, 0x04, 0x08, 0x10];
  const SUBJECTS = [
    name(["CN", "subject.example"], ["emailAddress", "me@Subject.example"]),
    name(["CN", "*.b.example"]),
  ];

  const HOST_NAMES = [
    ...["a.example.com", "*.example.com", "f*.example.com", "*f.example.com", "f*o.example.com", "*.com", "*"],
    ...["a.*.example.com", "*.*.example.com", "xn--*.example.com", "*.xn--b.example.com", "-*.example.com"],
    ...[
      "*.example.com.",
      ".example.com",
      "*.exa_mple.com",
      "*.-a.example.com",
      "A.EXAMPLE.com",
      "a.example.com\0.b.com",
    ],
    ...["a.example.com.", "", "*-.example.com", "x*.a-.example.com", "x*.example.com"],
  ];
  const HOSTS = [
    ...["a.example.com", "A.Example.COM", "foo.example.com", "f.example.com", "a.b.example.com", ".example.com"],
    ...["example.com", "xn--a.example.com", "*.example.com", "b.com", "x.b.example", "subject.example", ".example"],
    ...["a_b.example.com", "a.example.com.", "", ".", "fxn--a.example.com", "a.exa_mple.com", "a.a.example.com"],
    ...["a.xn--b.example.com", "-.example.com", "f-.example.com", "ä.example.com"],
  ];
  it.each([...HOST_NAMES, undefined])("a host or not: %j", (given) => {
    for (const subject of SUBJECTS) {
      const extensions = given === undefined ? [] : [alternativeNames(host(given))];
      const bytes = certificate({ subject, extensions });
      const [ours, theirs] = [new Certificate(bytes), new native.X509Certificate(bytes)];
      FLAGS.forEach((options, index) => {
        for (const asked of HOSTS)
          expect([options, asked, ours.checkHost(asked, BITS[index])]).toEqual([
            options,
            asked,
            theirs.checkHost(asked, options),
          ]);
      });
    }
  });

  it("a mailbox or not", () => {
    const utf8 = make.other("1.3.6.1.5.5.7.8.9", part(0x0c, text("ä@b.example")));
    const names = [[mailbox("Me@Example.com")], [mailbox('"a@b"@c.example')], [utf8], [mailbox("nobody")], []];
    const asked = ["Me@example.COM", "me@example.com", '"a@b"@C.example', '"a@B"@c.example', "ä@b.example", "@"];
    for (const subject of SUBJECTS)
      for (const given of names) {
        const extensions = given.length > 0 ? [alternativeNames(...given)] : [];
        const bytes = certificate({ subject, extensions });
        const [ours, theirs] = [new Certificate(bytes), new native.X509Certificate(bytes)];
        for (const one of [...asked, "me@subject.example", "me@Subject.example", "nobody", "NOBODY", ""])
          for (const [index, options] of FLAGS.entries())
            expect([one, ours.checkEmail(one, BITS[index])]).toEqual([one, theirs.checkEmail(one, options)]);
      }
  });

  it("an address or not", () => {
    const names = alternativeNames(make.address(8, 8, 8, 8), make.address(0xfe, 0x80, ...Array(13).fill(0), 9));
    const bytes = certificate({ extensions: [names] });
    const [ours, theirs] = [new Certificate(bytes), new native.X509Certificate(bytes)];
    const asked = ["8.8.8.8", "8.8.8.9", "fe80::9", "FE80:0::0:9", "::8.8.8.8", "::ffff:8.8.8.8"];
    for (const one of [...asked, "08.8.8.8", "fe80::9%lo", "8.8.8.8\0", "8.8.8", "", "a"]) {
      const own = answer(() => ours.checkIP(one, 0));
      expect([one, String(own).startsWith("TypeError") ? "refused" : own]).toEqual([
        one,
        // Older versions of Node answer nothing for some texts that are no address.
        /^[0-9a-f:.]+$/i.test(one) && !one.startsWith("08") && one !== "8.8.8" && one !== "a"
          ? theirs.checkIP(one)
          : "refused",
      ]);
    }
  });

  it("another one, or not", () => {
    const [root, leaf] = [0, 1].map(() => native.generateKeyPairSync("ec", { namedCurve: "prime256v1" })) as [
      native.KeyPairKeyObjectResult,
      native.KeyPairKeyObjectResult,
    ];
    const rsa = native.generateKeyPairSync("rsa", { modulusLength: 1024 });
    const [top, below] = [name(["CN", "Top  One"], ["O", "x"]), name(["CN", "below"])];
    const identifiers = [make.keyDigest(root), make.keyDigest(leaf)] as const;
    const issuer = (extensions: Uint8Array[], keys = root) =>
      certificate({ subject: top, keys, extensions, serial: 7 });
    const issuers = {
      plain: issuer([]),
      named: issuer([make.keyIdentifier(identifiers[0])]),
      "named otherwise": issuer([make.keyIdentifier(identifiers[1])]),
      "may sign": issuer([make.keyUsage(0x04)]),
      "must not sign": issuer([make.keyUsage(0x80)]),
      "another kind of key": issuer([], rsa),
      "another name": certificate({ subject: below, keys: root }),
      "the same name in other letters": certificate({ subject: name(["CN", " top one "], ["O", "X"]), keys: root }),
      "the same name in another order": certificate({ subject: name(["O", "x"], ["CN", "Top One"]), keys: root }),
    };
    const issued = (extensions: Uint8Array[]) =>
      certificate({ subject: below, issuer: top, keys: leaf, signer: root.privateKey, extensions });
    const leaves = { plain: issued([]), "with the issuer's key": issued([make.authorityKey(identifiers[0])]) };
    for (const [what, bytes] of Object.entries(leaves))
      for (const [who, other] of Object.entries(issuers)) {
        const [ours, own] = [bytes, other].map((one) => new Certificate(one));
        const [theirs, given] = [bytes, other].map((one) => new native.X509Certificate(one)) as [
          native.X509Certificate,
          native.X509Certificate,
        ];
        expect([what, who, ours.checkIssued(own), ours.verify(own.publicKey())]).toEqual([
          what,
          who,
          theirs.checkIssued(given),
          theirs.verify(given.publicKey),
        ]);
      }
  });
});

it("#10724 a public key that its owner signed", () => {
  const { publicKey, privateKey } = native.generateKeyPairSync("rsa", { modulusLength: 1024 });
  const key = new Uint8Array(publicKey.export({ format: "der", type: "spki" }));
  const signed = sequence(key, part(0x16, text("a word")));
  const algorithm = sequence(identifier(make.digitsOf("1.2.840.113549.1.1.11")), nothing());
  const signature = new Uint8Array(native.sign("sha256", signed, privateKey));
  const request = (word: Uint8Array) =>
    text(Buffer.from(sequence(word, algorithm, bits(signature))).toString("base64"));
  const forged = request(sequence(key, part(0x16, text("b word"))));
  const { Certificate: theirs } = native;
  for (const given of [request(signed), forged, text("nonsense"), text("%"), text("")]) {
    const view = Buffer.from(given);
    expect(crypto.certVerifySpkac(given)).toBe(theirs.verifySpkac(view));
    expect(crypto.certExportPublicKey(given)).toEqual(theirs.exportPublicKey(view));
    expect(crypto.certExportChallenge(given)).toEqual(theirs.exportChallenge(view));
  }
});

describe("#10724 a program", () => {
  const holds = (word: string) => {
    const { bindings } = shippedFiles(
      SHIPPED_LIBRARY,
      new Map([["crypto", new Set([word])]]) as never,
      (name) => name === word,
    );
    return bindings.map(({ name }) => name).filter((name) => name.includes("certificate"));
  };
  it("holds this only where it asks for a certificate", () => {
    expect(holds("createHash")).toEqual([]);
    expect(holds("X509Certificate")).toContain("crypto/certificates");
  });

  it("reads one under WASI as in Node", async () => {
    const issuer = native.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const top = certificate({ subject: name(["CN", "top"]), keys: issuer, extensions: [make.constraints(true)] });
    const extensions = [alternativeNames(host("*.example.com"), make.address(127, 0, 0, 1))];
    const leaf = certificate({ issuer: name(["CN", "top"]), signer: issuer.privateKey, extensions });
    const { wasi, node } = await runOnWasiAndNode(`
      import { X509Certificate } from "node:crypto";
      const [top, leaf] = ["${top.toString("base64")}", "${leaf.toString("base64")}"]
        .map((text) => new X509Certificate(Buffer.from(text, "base64")));
      console.log(leaf.subject + "|" + leaf.subjectAltName + "|" + leaf.validTo + "|" + leaf.fingerprint256);
      console.log(String(leaf.checkHost("a.example.com")) + " " + String(leaf.checkHost("example.com")));
      console.log(String(leaf.checkIP("127.0.0.1")) + " " + top.ca + " " + leaf.ca);
      console.log(leaf.checkIssued(top) + " " + leaf.verify(top.publicKey) + " " + top.verify(leaf.publicKey));
    `);
    expect([wasi.lines, wasi.code, wasi.errors]).toEqual([node.lines, 0, ""]);
  }, 600_000);
});
