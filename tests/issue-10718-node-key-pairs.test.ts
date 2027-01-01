// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10718: key pairs, their documents and signatures in Node's `crypto`, against the OpenSSL of the Node that runs the tests.
import * as native from "node:crypto";
import { describe, expect, it } from "vitest";

import { shippedFiles } from "../src/node/library/library-text.js";
import { SHIPPED_LIBRARY } from "../src/node/library/shipped-library.js";
import { nodeBindings } from "./helpers/node-bindings.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const crypto = nodeBindings().internalBinding("crypto");
const { kKeyTypePrivate, kKeyTypePublic, kKeyFormatDER, kKeyFormatPEM, kKeyFormatJWK } = crypto;
const { kKeyEncodingPKCS1, kKeyEncodingPKCS8, kKeyEncodingSPKI, kKeyEncodingSEC1, kCryptoJobSync } = crypto;
const generate = native.generateKeyPairSync as (type: string, options?: object) => native.KeyPairKeyObjectResult;

const CURVES = ["prime256v1", "secp384r1", "secp521r1", "secp256k1", "secp224r1", "prime192v1"];
const BRAINPOOL = ["brainpoolP256r1", "brainpoolP384r1", "brainpoolP512r1"];
const RAW = ["ed25519", "ed448", "x25519", "x448"];
const RESTRICTED = { modulusLength: 1024, hashAlgorithm: "sha256", mgf1HashAlgorithm: "sha512", saltLength: 12 };
/** By the name of the case; made once, since all cases only read them. */
const KEYS: Record<string, native.KeyPairKeyObjectResult> = {
  rsa: generate("rsa", { modulusLength: 1024 }),
  "rsa, not whole bytes": generate("rsa", { modulusLength: 1031 }),
  "rsa-pss": generate("rsa-pss", { modulusLength: 1024 }),
  "rsa-pss, restricted": generate("rsa-pss", RESTRICTED),
  ...Object.fromEntries([...CURVES, ...BRAINPOOL].map((namedCurve) => [namedCurve, generate("ec", { namedCurve })])),
  ...Object.fromEntries(RAW.map((type) => [type, generate(type)])),
};
const names = Object.keys(KEYS);
const isOf = (name: string, ...types: string[]) => types.includes(KEYS[name]!.publicKey.asymmetricKeyType!);

const handleOf = (type: number, data: unknown, format: number, encoding: number | null = null, passphrase?: Buffer) => {
  const handle = new crypto.KeyObjectHandle();
  handle.init(type, data, format, encoding, passphrase ?? null, null);
  return handle;
};
/** The same key in js2's hands. */
const ours = ({ publicKey, privateKey }: native.KeyPairKeyObjectResult) => ({
  open: handleOf(kKeyTypePublic, publicKey.export({ format: "der", type: "spki" }), kKeyFormatDER, kKeyEncodingSPKI),
  secret: handleOf(kKeyTypePrivate, privateKey.export({ format: "pem", type: "pkcs8" }), kKeyFormatPEM),
});
const keyArguments = (key: unknown) => [key, undefined, undefined, undefined, undefined];
/** What a job answers; it throws what the job ended with. */
const answered = (job: { run(): [Error | undefined, unknown] }): any => {
  const [error, value] = job.run();
  if (error) throw error;
  return value;
};

describe("#10718 a key", () => {
  it.each(names)("reads and writes the documents of OpenSSL: %s", (name) => {
    const { publicKey, privateKey } = KEYS[name]!;
    const { open, secret } = ours(KEYS[name]!);
    const forms: [string, number][] = [["pkcs8", kKeyEncodingPKCS8]];
    if (isOf(name, "rsa")) forms.push(["pkcs1", kKeyEncodingPKCS1]);
    if (isOf(name, "ec")) forms.push(["sec1", kKeyEncodingSEC1]);
    for (const [type, encoding] of forms) {
      const document = privateKey.export({ format: "der", type: type as "pkcs8" });
      expect(secret.export(kKeyFormatDER, encoding)).toEqual(document);
      expect(secret.export(kKeyFormatPEM, encoding)).toBe(privateKey.export({ format: "pem", type: type as "pkcs8" }));
      expect(handleOf(kKeyTypePrivate, document, kKeyFormatDER, encoding).equals(secret)).toBe(true);
    }
    expect(open.export(kKeyFormatPEM, kKeyEncodingSPKI)).toBe(publicKey.export({ format: "pem", type: "spki" }));
    expect(handleOf(kKeyTypePublic, secret.export(kKeyFormatPEM, kKeyEncodingPKCS8), kKeyFormatPEM).equals(open)).toBe(
      true,
    );
  });

  it.each(names)("is locked with a passphrase, as in OpenSSL: %s", (name) => {
    const { privateKey } = KEYS[name]!;
    const { secret } = ours(KEYS[name]!);
    const forms: [string, number][] = [["pkcs8", kKeyEncodingPKCS8]];
    if (isOf(name, "rsa")) forms.push(["pkcs1", kKeyEncodingPKCS1]);
    if (isOf(name, "ec")) forms.push(["sec1", kKeyEncodingSEC1]);
    const passphrase = Buffer.from("a secret");
    for (const cipher of ["aes-256-cbc", "des-ede3-cbc"])
      for (const [type, encoding] of forms) {
        const locked = secret.export(kKeyFormatPEM, encoding, cipher, passphrase);
        expect(native.createPrivateKey({ key: locked, passphrase }).equals(privateKey)).toBe(true);
        const text = privateKey.export({ format: "pem", type: type as "pkcs8", cipher, passphrase });
        expect(handleOf(kKeyTypePrivate, text, kKeyFormatPEM, null, passphrase).equals(secret)).toBe(true);
        expect(() => handleOf(kKeyTypePrivate, text, kKeyFormatPEM, null, Buffer.from("wrong"))).toThrow();
        expect(() => handleOf(kKeyTypePrivate, text, kKeyFormatPEM)).toThrow("interrupted or cancelled");
      }
  });

  // Node 24 and 25 write the members in different orders.
  const inOrder = (key: object) => JSON.stringify(key, Object.keys(key).toSorted());
  it.each(names)("tells of itself what Node tells: %s", (name) => {
    const { publicKey, privateKey } = KEYS[name]!;
    const { open, secret } = ours(KEYS[name]!);
    expect(open.getAsymmetricKeyType()).toBe(publicKey.asymmetricKeyType);
    const { publicExponent, ...details } = isOf(name, ...RAW) ? {} : open.keyDetail({});
    if (publicExponent) details.publicExponent = BigInt(`0x${Buffer.from(publicExponent).toString("hex")}`);
    expect(details).toEqual(publicKey.asymmetricKeyDetails);
    for (const [handle, key] of [
      [open, publicKey],
      [secret, privateKey],
    ]) {
      const texts = [() => key.export({ format: "jwk" }), () => handle.exportJwk({}, false)].map((write) => {
        try {
          return inOrder(write() as object);
        } catch (error) {
          return (error as Error).message;
        }
      });
      expect(texts[1]).toBe(texts[0]);
      if (texts[0]!.startsWith("{"))
        expect(handleOf(handle.getKeyType(), JSON.parse(texts[0]!), kKeyFormatJWK).equals(handle)).toBe(true);
    }
  });

  it("comes with the numbers of its curve instead of the name", () => {
    const pair = generate("ec", { namedCurve: "secp256k1", paramEncoding: "explicit" });
    const { open, secret } = ours(pair);
    expect(open.keyDetail({})).toEqual({ namedCurve: "secp256k1" });
    expect(secret.export(kKeyFormatPEM, kKeyEncodingPKCS8)).toBe(
      pair.privateKey.export({ format: "pem", type: "pkcs8" }),
    );
  });

  it("is refused with the errors of OpenSSL", () => {
    const [pkcs8, spki] = [
      { format: "der", type: "pkcs8" },
      { format: "der", type: "spki" },
    ] as const;
    const { privateKey, publicKey } = KEYS.prime256v1!;
    const other = generate("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
    const jwk = privateKey.export({ format: "jwk" });
    const failure = (action: () => unknown) => {
      try {
        return action();
      } catch (error) {
        const { name, code, message } = error as NodeJS.ErrnoException;
        return { name, code, message };
      }
    };
    for (const key of [Buffer.from("xx"), publicKey.export(spki), Buffer.of(0x30, 3, 2, 1, 0).subarray(0, 2)])
      expect(failure(() => handleOf(kKeyTypePublic, key.subarray(1), kKeyFormatDER, kKeyEncodingSPKI))).toEqual(
        failure(() => native.createPublicKey({ key: key.subarray(1), ...spki })),
      );
    expect(failure(() => handleOf(kKeyTypePrivate, Buffer.from("xx"), kKeyFormatDER, kKeyEncodingPKCS8))).toEqual(
      failure(() => native.createPrivateKey({ key: Buffer.from("xx"), ...pkcs8 })),
    );
    for (const text of ["", "no key", publicKey.export({ format: "pem", type: "spki" })])
      expect(failure(() => handleOf(kKeyTypePrivate, text, kKeyFormatPEM))).toEqual(
        failure(() => native.createPrivateKey(text)),
      );
    // As Node 24 says it: Node 25 looks at some members itself, and takes a pair whose halves do not belong together.
    const INVALID = "ERR_CRYPTO_INVALID_JWK";
    for (const [key, code, message] of [
      [{}, INVALID, "Invalid JWK format"],
      [{ kty: "no" }, INVALID, "no is not a supported JWK key type"],
      [{ ...jwk, d: undefined }, INVALID, "JWK does not contain private key material"],
      [{ ...jwk, d: other.d }, INVALID, "Invalid JWK EC key"],
      [{ ...jwk, crv: "no" }, "ERR_CRYPTO_INVALID_CURVE", "Invalid EC curve name"],
    ])
      expect(failure(() => handleOf(kKeyTypePrivate, key, kKeyFormatJWK))).toEqual({
        name: "TypeError",
        code,
        message,
      });
  });
});

describe("#10718 a new pair", () => {
  const { RsaKeyPairGenJob, EcKeyPairGenJob, NamedKeyPairGenJob } = crypto;
  const forms = [kKeyFormatPEM, kKeyEncodingSPKI, kKeyFormatPEM, kKeyEncodingPKCS8];
  it.each([
    ["rsa", () => new RsaKeyPairGenJob(kCryptoJobSync, 0, 1024, 65537, ...forms), { modulusLength: 1024 }],
    [
      "rsa-pss",
      () => new RsaKeyPairGenJob(kCryptoJobSync, 1, 1024, 3, "sha256", "sha1", 7, ...forms),
      { saltLength: 7 },
    ],
    ["ec", () => new EcKeyPairGenJob(kCryptoJobSync, "P-384", 1, ...forms), { namedCurve: "secp384r1" }],
    ...RAW.map((type) => [type, () => new NamedKeyPairGenJob(kCryptoJobSync, type, ...forms), {}] as const),
  ] as const)("is one for OpenSSL: %s", (type, make, details) => {
    const [open, secret] = answered(make() as any);
    const key = native.createPublicKey(open);
    expect(native.createPublicKey(secret).equals(key)).toBe(true);
    expect(key.asymmetricKeyType).toBe(type);
    expect(key.asymmetricKeyDetails).toMatchObject(details);
  });

  it("is refused where OpenSSL refuses it", () => {
    expect(() => answered(new RsaKeyPairGenJob(kCryptoJobSync, 0, 100, 3))).toThrow("key size too small");
    expect(() => answered(new RsaKeyPairGenJob(kCryptoJobSync, 0, 512, 2))).toThrow("pub exponent out of range");
    expect(() => new EcKeyPairGenJob(kCryptoJobSync, "nope", 1)).toThrow("Invalid EC curve name");
    expect(() => new NamedKeyPairGenJob(kCryptoJobSync, "nope")).toThrow("must be a supported key type");
  });
});

interface Options {
  readonly digest: string | null;
  readonly padding?: number;
  readonly saltLength?: number;
  readonly dsaEncoding?: "der" | "ieee-p1363";
  readonly context?: Buffer;
}
const message = Buffer.from("some message");
const { RSA_PKCS1_PADDING, RSA_PKCS1_PSS_PADDING, RSA_PKCS1_OAEP_PADDING, RSA_NO_PADDING } = native.constants;

describe("#10718 a signature", () => {
  const job = (use: number, key: unknown, options: Options, signature?: Uint8Array, text = message) => {
    const { digest, saltLength, padding, dsaEncoding, context } = options;
    const encoding = dsaEncoding === "ieee-p1363" ? crypto.kSigEncP1363 : crypto.kSigEncDER;
    const rest = [text, digest, saltLength, padding, encoding, context, signature];
    return answered(new crypto.SignJob(kCryptoJobSync, use, ...keyArguments(key), ...rest));
  };
  const cases = names
    .filter((name) => !name.startsWith("x"))
    .flatMap((name): [string, Options][] => {
      // Node 25.9 has no context for this one; see the example of the RFC below.
      if (name === "ed25519") return [[name, { digest: null }]];
      if (name === "ed448") return [undefined, Buffer.from("c")].map((context) => [name, { digest: null, context }]);
      if (name === "rsa-pss, restricted")
        return [undefined, 12, 40].map((saltLength) => [name, { digest: "sha256", saltLength }]);
      const digests = ["sha256", "sha1", "sha3-256", "sha512-256"];
      if (name === "rsa-pss") return digests.map((digest) => [name, { digest }]);
      if (name.startsWith("rsa"))
        return digests.flatMap((digest) => [
          [name, { digest, padding: RSA_PKCS1_PADDING }],
          [name, { digest, padding: RSA_PKCS1_PSS_PADDING, saltLength: -2 }],
          [name, { digest, padding: RSA_PKCS1_PSS_PADDING, saltLength: 5 }],
        ]);
      return [...digests, "sha512"].flatMap((digest) => [
        [name, { digest, dsaEncoding: "der" }],
        [name, { digest, dsaEncoding: "ieee-p1363" }],
      ]);
    });

  it.each(cases)("goes both ways between js2 and OpenSSL: %s, %j", (name, options) => {
    const { publicKey, privateKey } = KEYS[name]!;
    const { open, secret } = ours(KEYS[name]!);
    const { digest, ...rest } = options;
    const made = Buffer.from(job(crypto.kSignJobModeSign, secret, options));
    expect(native.verify(digest, message, { key: publicKey, ...rest } as any, made)).toBe(true);
    const given = native.sign(digest, message, { key: privateKey, ...rest } as any);
    expect(job(crypto.kSignJobModeVerify, open, options, given)).toBe(true);
    for (const at of [3, given.length - 1]) {
      const forged = Buffer.from(given);
      forged[at]! ^= 1;
      expect(job(crypto.kSignJobModeVerify, open, options, forged)).toBe(false);
    }
    expect(job(crypto.kSignJobModeVerify, open, options, given.subarray(1))).toBe(false);
  });

  it("is that of RFC 8032 for Ed25519 with a context", () => {
    const [d, x] = [
      "0305334e381af78f141cb666f6199f57bc3495335a256a95bd2a55bf546663f6",
      "dfc9425e4f968f7f0c29f0259cf5f9aed6851c2bb4ad8bfb860cfee0ab248292",
    ].map((digits) => Buffer.from(digits, "hex").toString("base64url"));
    const secret = handleOf(kKeyTypePrivate, { kty: "OKP", crv: "Ed25519", d, x }, kKeyFormatJWK);
    const given = Buffer.from("f726936d19c800494e3fdaff20b276a8", "hex");
    const made = job(crypto.kSignJobModeSign, secret, { digest: null, context: Buffer.from("foo") }, undefined, given);
    expect(Buffer.from(made).toString("hex")).toBe(
      "55a4cc2f70a54e04288c5f4cd1e45a7bb520b36292911876cada7323198dd87a8b36950b95130022907a7fb7c4e9b2d5f6cca685a587b4b21f4b888e4e7edb0d",
    );
  });

  it("answers what OpenSSL says of options that do not fit the key", () => {
    const outcome = (action: () => unknown) => {
      try {
        action();
        return "done";
      } catch (error) {
        return (error as Error).message;
      }
    };
    const salts = [-5, -4, -3, -2, -1, 0, 5, 20, 200].map((saltLength) => ({ digest: "sha256", saltLength }));
    const paddings = [1, 3, 4, 6, 99].map((padding) => ({ digest: "sha256", padding, saltLength: 20 }));
    const digests = [null, "sha1", "md5", "sha512", "shake128"].map((digest) => ({ digest }));
    for (const name of ["rsa", "rsa-pss", "rsa-pss, restricted", "prime256v1", "ed25519", "x25519"])
      for (const options of [...salts, ...paddings, ...digests, { digest: null, context: Buffer.alloc(256) }]) {
        const { digest, ...rest } = options as Options;
        // Node's own file sets the salt where only this padding is given.
        const key = { key: KEYS[name]!.privateKey, ...rest };
        const expected = outcome(() => native.sign(digest, message, key));
        const { secret } = ours(KEYS[name]!);
        expect([name, options, outcome(() => job(crypto.kSignJobModeSign, secret, options as Options))]).toEqual([
          name,
          options,
          expected,
        ]);
      }
  });

  it("is made of a message in parts, once", () => {
    const { open, secret } = ours(KEYS.prime256v1!);
    const signing = new crypto.Sign();
    signing.init("sha256");
    for (const letter of message.toString()) signing.update(letter, "utf8");
    const signature = signing.sign(...keyArguments(secret), undefined, undefined, crypto.kSigEncDER);
    expect(native.verify("sha256", message, KEYS.prime256v1!.publicKey, signature)).toBe(true);
    const again = [...keyArguments(secret), undefined, undefined, crypto.kSigEncDER];
    expect(() => signing.sign(...again)).toThrow("Not initialised");
    const verifying = new crypto.Verify();
    verifying.init("sha256");
    verifying.update(message);
    expect(verifying.verify(...keyArguments(open), signature, undefined, undefined, crypto.kSigEncDER)).toBe(true);
  });
});

describe("#10718 who wants to deceive", () => {
  const { DerReader, bits, bytesOfHex, identifier, integer, nothing, numberedPart, octets, sequence } =
    nodeBindings().internalBinding("cryptography/der");
  const isRight = (key: unknown, signature: Uint8Array, digest: string | null, padding?: number, salt?: number) => {
    const rest = [message, digest, salt, padding, crypto.kSigEncDER, undefined, signature];
    return answered(new crypto.SignJob(kCryptoJobSync, crypto.kSignJobModeVerify, ...keyArguments(key), ...rest));
  };
  /** Whether each side takes the document for a key. */
  const takers = (document: Uint8Array, isPrivate: boolean) => {
    const [type, encoding] = isPrivate ? ["pkcs8", kKeyEncodingPKCS8] : ["spki", kKeyEncodingSPKI];
    const given = { key: Buffer.from(document), format: "der", type } as any;
    const kind = isPrivate ? kKeyTypePrivate : kKeyTypePublic;
    return [
      () => handleOf(kind, given.key, kKeyFormatDER, encoding),
      () => (isPrivate ? native.createPrivateKey(given) : native.createPublicKey(given)),
    ].map((take) => {
      try {
        take();
        return true;
      } catch {
        return false;
      }
    });
  };

  it("signs for no key of small order", () => {
    for (const [type, digits, size] of [
      ["ed25519", "2b6570", 32],
      ["ed448", "2b6571", 57],
    ] as const) {
      const key = new Uint8Array(size).fill(1, 0, 1);
      const open = handleOf(kKeyTypePublic, sequence(sequence(identifier(digits)), bits(key)), kKeyFormatDER, 2);
      const signature = new Uint8Array(2 * size).fill(1, 0, 1);
      expect([type, isRight(open, signature, null)]).toEqual([type, false]);
    }
  });

  it("writes the two numbers of a signature in one way only", () => {
    const { publicKey, privateKey } = KEYS.prime256v1!;
    const { open } = ours(KEYS.prime256v1!);
    const signature = native.sign("sha256", message, privateKey);
    const parts = signature.subarray(2);
    const long = Buffer.concat([Buffer.of(0x30, parts.length + 1, 2, parts[1]! + 1, 0), parts.subarray(2)]);
    const forms = [
      signature,
      long,
      Buffer.concat([Buffer.of(0x30, 0x81, parts.length), parts]),
      Buffer.concat([Buffer.of(0x30, 0x82, 0, parts.length), parts]),
      Buffer.concat([signature, Buffer.of(0)]),
    ];
    expect(forms.map((form) => isRight(open, form, "sha256"))).toEqual([true, false, false, false, false]);
    expect(forms.map((form) => native.verify("sha256", message, publicKey, form))).toEqual(
      forms.map((form) => isRight(open, form, "sha256")),
    );
  });

  it("learns nothing from a private key of RSA with a wrong part", () => {
    const { publicKey, privateKey } = KEYS.rsa!;
    const jwk = privateKey.export({ format: "jwk" });
    const flipped = (text: string) => {
      const bytes = Buffer.from(text, "base64url");
      bytes[9]! ^= 1;
      return bytes.toString("base64url");
    };
    for (const wrong of [
      { dp: flipped(jwk.dp!) },
      { dq: flipped(jwk.dq!) },
      { qi: flipped(jwk.qi!) },
      { p: jwk.q, q: jwk.p },
    ]) {
      const secret = handleOf(kKeyTypePrivate, { ...jwk, ...wrong }, kKeyFormatJWK);
      const rest = [message, "sha256", undefined, undefined, undefined, undefined, undefined];
      const job = new crypto.SignJob(kCryptoJobSync, crypto.kSignJobModeSign, ...keyArguments(secret), ...rest);
      expect(native.verify("sha256", message, publicKey, Buffer.from(answered(job)))).toBe(true);
    }
  });

  it("finds a salt shorter than the key asks for refused", () => {
    const pair = generate("rsa-pss", { ...RESTRICTED, mgf1HashAlgorithm: "sha256", saltLength: 40 });
    const { open, secret } = ours(pair);
    const signature = native.sign("sha256", message, { key: pair.privateKey, saltLength: 50 });
    expect(native.verify("sha256", message, pair.publicKey, signature)).toBe(false);
    expect([undefined, 50, -2].map((salt) => isRight(open, signature, "sha256", undefined, salt))).toEqual([
      false,
      true,
      true,
    ]);
    const signing = [...keyArguments(secret), message, "sha256", -1];
    const refused = new crypto.SignJob(kCryptoJobSync, crypto.kSignJobModeSign, ...signing);
    expect(() => answered(refused)).toThrow("pss saltlen too small");
    expect(() => isRight(open, signature, "sha256", undefined, -1)).toThrow("pss saltlen too small");
  });

  it("finds a document that says more or something else refused, where OpenSSL does", () => {
    const outer = (key: native.KeyObject, type: "spki" | "pkcs8") =>
      DerReader.outer(new Uint8Array(key.export({ format: "der", type } as any) as Buffer));
    const curve = outer(KEYS.prime256v1!.publicKey, "spki");
    const [algorithm, point] = [curve.whole(), curve.bits()];
    const edwards = outer(KEYS.ed25519!.publicKey, "spki");
    const [, edwardsPoint] = [edwards.whole(), edwards.bits()];
    const pss = outer(KEYS["rsa-pss"]!.publicKey, "spki");
    const [, modulus] = [pss.whole(), pss.bits()];
    const withRestrictions = (...parts: Uint8Array[]) =>
      sequence(sequence(identifier("2a864886f70d01010a"), sequence(...parts)), bits(modulus));
    const hash = (digits: string) => sequence(identifier(digits), nothing());
    const [sha256, unknown] = [hash("608648016503040201"), hash("608648016503040255")];
    const open: [boolean, Uint8Array][] = [
      [true, sequence(algorithm, bits(point))],
      [false, sequence(algorithm, bits(point), nothing())],
      [false, sequence(sequence(identifier("2b6570"), nothing()), bits(edwardsPoint))],
      [true, withRestrictions(numberedPart(0, sha256))],
      [false, withRestrictions(numberedPart(0, unknown))],
      [false, withRestrictions(numberedPart(1, sequence(identifier("2a864886f70d010109"), sha256)))],
    ];
    for (const [isTaken, document] of open) expect(takers(document, false)).toEqual([isTaken, isTaken]);

    const secret = outer(KEYS.prime256v1!.privateKey, "pkcs8");
    secret.integer();
    secret.whole();
    const inner = DerReader.outer(secret.octets());
    inner.integer();
    const number = inner.octets();
    const wrongPoint = Uint8Array.from(point);
    wrongPoint[40]! ^= 1;
    const whole = (...parts: Uint8Array[]) =>
      sequence(integer(0), algorithm, octets(sequence(integer(1), octets(number), ...parts)));
    const closed: [boolean, Uint8Array][] = [
      [true, whole()],
      [true, whole(numberedPart(1, bits(point)))],
      [false, whole(numberedPart(1, bits(wrongPoint)))],
      [false, whole(numberedPart(1, bits(point)), nothing())],
    ];
    for (const [isTaken, document] of closed) expect(takers(document, true)).toEqual([isTaken, isTaken]);
  });

  it("gets no name for a curve with another first point", () => {
    const { publicKey } = generate("ec", { namedCurve: "prime256v1", paramEncoding: "explicit" });
    const document = Buffer.from(publicKey.export({ format: "der", type: "spki" }));
    const { base } = nodeBindings().internalBinding("cryptography/named-curves").curveNumbers("prime256v1");
    const at = document.indexOf(Buffer.from(bytesOfHex(base)));
    // Another point of the curve: the key itself.
    document.copy(document, at, document.length - 65);
    expect(() => handleOf(kKeyTypePublic, document, kKeyFormatDER, kKeyEncodingSPKI)).toThrow();
  });

  it("gets no nonsense for a public key without sense", () => {
    const { n, e } = KEYS.rsa!.publicKey.export({ format: "jwk" });
    const even = Buffer.from(n!, "base64url");
    even[127]! &= 0xfe;
    for (const wrong of [{ n: even.toString("base64url") }, { e: Buffer.alloc(129, 1).toString("base64url") }]) {
      const open = handleOf(kKeyTypePublic, { kty: "RSA", n, e, ...wrong }, kKeyFormatJWK);
      const hide = () => crypto.publicEncrypt(...keyArguments(open), message, RSA_PKCS1_PADDING);
      expect(hide).toThrow("data too large for modulus");
    }
  });
});

describe("#10718 RSA hides a message", () => {
  const { publicKey, privateKey } = KEYS.rsa!;
  const { open, secret } = ours(KEYS.rsa!);
  const hidden = (use: string, key: unknown, text: Buffer, padding: number, ...rest: unknown[]) =>
    crypto[use](...keyArguments(key), text, padding, ...rest);

  it("both ways between js2 and OpenSSL", () => {
    const label = Buffer.from("label");
    for (const padding of [RSA_PKCS1_PADDING, RSA_PKCS1_OAEP_PADDING])
      for (const oaepHash of ["sha1", "sha256"]) {
        const options = { padding, oaepHash, oaepLabel: label };
        const made = hidden("publicEncrypt", open, message, padding, oaepHash, label);
        expect(native.privateDecrypt({ key: privateKey, ...options }, made)).toEqual(message);
        const given = native.publicEncrypt({ key: publicKey, ...options }, message);
        expect(hidden("privateDecrypt", secret, given, padding, oaepHash, label)).toEqual(message);
      }
    const signed = hidden("privateEncrypt", secret, message, RSA_PKCS1_PADDING);
    expect(signed).toEqual(native.privateEncrypt(privateKey, message));
    expect(hidden("publicDecrypt", open, signed, RSA_PKCS1_PADDING)).toEqual(message);
  });

  it("answers a wrong message as OpenSSL does, which does not tell that it was wrong", () => {
    for (let round = 0; round < 20; round++) {
      const wrong = native.randomBytes(128);
      wrong[0] = 0;
      const expected = native.privateDecrypt({ key: privateKey, padding: RSA_PKCS1_PADDING }, wrong);
      expect(hidden("privateDecrypt", secret, wrong, RSA_PKCS1_PADDING)).toEqual(expected);
    }
    expect(() => hidden("privateDecrypt", secret, Buffer.alloc(128, 1), RSA_PKCS1_OAEP_PADDING)).toThrow(
      "oaep decoding error",
    );
    expect(() => hidden("publicEncrypt", open, Buffer.alloc(128, 255), RSA_NO_PADDING)).toThrow(
      "data too large for modulus",
    );
  });
});

describe("#10718 one secret of two pairs", () => {
  it.each([...CURVES, ...BRAINPOOL, "x25519", "x448"])("is OpenSSL's: %s", (name) => {
    const other = RAW.includes(name) ? generate(name) : generate("ec", { namedCurve: name });
    const expected = native.diffieHellman({ privateKey: KEYS[name]!.privateKey, publicKey: other.publicKey });
    const [own, others] = [ours(KEYS[name]!).secret, ours(other).open];
    const job = new crypto.DHBitsJob(kCryptoJobSync, ...keyArguments(others), ...keyArguments(own));
    expect(Buffer.from(answered(job))).toEqual(expected);
  });

  it("is ECDH's", () => {
    const [mine, theirs] = [new crypto.ECDH("secp384r1"), native.createECDH("secp384r1")];
    mine.generateKeys();
    theirs.generateKeys();
    for (const [form, format] of [
      [2, "compressed"],
      [4, "uncompressed"],
      [6, "hybrid"],
    ] as const) {
      expect(mine.computeSecret(theirs.getPublicKey(null, format))).toEqual(
        theirs.computeSecret(mine.getPublicKey(form)),
      );
      expect(crypto.ECDHConvertKey(theirs.getPublicKey(), "secp384r1", form)).toEqual(
        theirs.getPublicKey(null, format),
      );
    }
    expect(mine.computeSecret(Buffer.alloc(3))).toBe("ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY");
    expect(() => mine.setPrivateKey(Buffer.alloc(3))).toThrow("Private key is not valid for specified curve.");
  });
});

const texts = (name: string) => JSON.stringify(KEYS[name]!.privateKey.export({ format: "pem", type: "pkcs8" }));
const PROGRAM = `
import { createHash, createPrivateKey, createPublicKey, createSign, createVerify, diffieHellman, generateKeyPairSync, sign, verify } from "node:crypto";
const say = (...values) => process.stdout.write(values.join(" ") + "\\n");
const failure = (action) => { try { return action(); } catch ({ name, code, message }) { return [name, code, message]; } };
const text = Buffer.from("some text");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const curve = createPrivateKey(${texts("prime256v1")});
const rsa = createPrivateKey(${texts("rsa")});
const edwards = createPrivateKey(${texts("ed25519")});
for (const key of [curve, rsa, edwards]) {
  const open = createPublicKey(key);
  say(key.type, key.asymmetricKeyType, open.export({ format: "pem", type: "spki" }));
  const jwk = key.export({ format: "jwk" });
  say(JSON.stringify(jwk, Object.keys(jwk).sort()));
  const hash = key === edwards ? null : "sha256";
  const signature = sign(hash, text, key);
  say(verify(hash, text, open, signature), verify(hash, Buffer.from("other"), open, signature));
}
say(digest(sign("sha256", text, rsa)), digest(sign(null, text, edwards)));
const signature = createSign("sha384").update("some ").update("text").sign(rsa);
say(digest(signature), createVerify("sha384").update(text).verify(createPublicKey(rsa), signature));
const [one, other] = [generateKeyPairSync("x25519"), generateKeyPairSync("x25519")];
say(diffieHellman({ privateKey: one.privateKey, publicKey: other.publicKey })
  .equals(diffieHellman({ privateKey: other.privateKey, publicKey: one.publicKey })));
say(failure(() => createPrivateKey("nothing")), failure(() => sign("sha256", text, edwards)), failure(() => sign("nope", text, rsa)));
`;

it("#10718 a WASI command signs as Node does", { timeout: 900_000 }, async () => {
  const { wasi, node } = await runOnWasiAndNode(PROGRAM);
  expect(wasi.lines).toEqual(node.lines);
  expect([wasi.code, wasi.errors]).toEqual([0, ""]);
});

it("#10718 a program that has no key pair holds no code for one", () => {
  const bindingsOf = (member: string) => {
    const uses = new Map([["crypto", new Set([member])]]);
    return shippedFiles(SHIPPED_LIBRARY, uses, (word) => word === member).bindings.map(({ name }) => name);
  };
  const isOfPairs = (name: string) =>
    /key-documents|-keys$|signatures|key-pair|key-agreement|rsa|curves|weierstrass|edwards/.test(name);
  expect(bindingsOf("sign").filter(isOfPairs)).toEqual(
    expect.arrayContaining(["crypto/signatures", "crypto/rsa-keys"]),
  );
  for (const member of ["createHash", "createHmac", "createCipheriv"])
    expect(bindingsOf(member).filter(isOfPairs)).toEqual([]);
});
