// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The numbers by which TLS names things (RFC 8446, RFC 5246). */

export const [TLS12, TLS13] = [0x0303, 0x0304];

/** What a record holds. */
export const CONTENT = { cipherChange: 20, alert: 21, handshake: 22, data: 23 } as const;

export const MESSAGE = {
  helloRequest: 0,
  clientHello: 1,
  serverHello: 2,
  ticket: 4,
  encryptedExtensions: 8,
  certificate: 11,
  serverKeyExchange: 12,
  certificateRequest: 13,
  serverHelloDone: 14,
  certificateVerify: 15,
  clientKeyExchange: 16,
  finished: 20,
  certificateStatus: 22,
  keyUpdate: 24,
  /** Stands in the transcript for a first hello that the server did not take. */
  helloHash: 254,
} as const;

export const EXTENSION = {
  serverName: 0,
  status: 5,
  groups: 10,
  pointFormats: 11,
  schemes: 13,
  protocols: 16,
  extendedSecret: 23,
  ticket: 35,
  sharedKey: 41,
  versions: 43,
  cookie: 44,
  sharedKeyModes: 45,
  authorities: 47,
  keyShare: 51,
  renegotiation: 0xff01,
} as const;

export const ALERT = {
  close: 0,
  unexpectedMessage: 10,
  badRecord: 20,
  recordOverflow: 22,
  handshakeFailure: 40,
  badCertificate: 42,
  illegalParameter: 47,
  decodeError: 50,
  decryptError: 51,
  protocolVersion: 70,
  internalError: 80,
  inappropriateFallback: 86,
  userCanceled: 90,
  noRenegotiation: 100,
  missingExtension: 109,
  unsupportedExtension: 110,
  unrecognizedName: 112,
  certificateRequired: 116,
  noProtocol: 120,
} as const;

/** How a certificate's key signs a handshake. */
export const SCHEME = {
  rsaPkcs1Sha1: 0x0201,
  ecdsaSha1: 0x0203,
  rsaPkcs1Sha256: 0x0401,
  ecdsaP256Sha256: 0x0403,
  rsaPkcs1Sha384: 0x0501,
  ecdsaP384Sha384: 0x0503,
  rsaPkcs1Sha512: 0x0601,
  ecdsaP521Sha512: 0x0603,
  rsaPssSha256: 0x0804,
  rsaPssSha384: 0x0805,
  rsaPssSha512: 0x0806,
  ed25519: 0x0807,
  ed448: 0x0808,
  rsaPssPssSha256: 0x0809,
  rsaPssPssSha384: 0x080a,
  rsaPssPssSha512: 0x080b,
} as const;
