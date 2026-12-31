// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What ends a connection, in the words and with the numbers of OpenSSL (`sslerr.h`). */

const REASONS = {
  // An error of another part of OpenSSL, as the one for TLS passes it on.
  "ASN1 lib": 0x8000d,
  "bad extension": 110,
  "bad key share": 108,
  "bad key update": 122,
  "bad record type": 443,
  "bad signature": 123,
  "binder does not verify": 253,
  "callback failed": 234,
  "ciphersuite digest has changed": 218,
  "data length too long": 146,
  "decryption failed or bad record mac": 281,
  "digest check failed": 149,
  "excessive message size": 152,
  "extra data in message": 153,
  "inappropriate fallback": 373,
  "inconsistent extms": 104,
  "invalid session id": 999,
  "length mismatch": 159,
  "missing sigalgs extension": 112,
  "missing supported groups extension": 209,
  "no application protocol": 235,
  "no protocols available": 191,
  "no shared cipher": 193,
  "no suitable key share": 101,
  "no suitable signature algorithm": 118,
  "packet length too long": 198,
  "peer did not return a certificate": 199,
  "renegotiation mismatch": 337,
  "too many key updates": 132,
  "unexpected message": 244,
  "unknown alert type": 246,
  "unsafe legacy renegotiation disabled": 338,
  "unsolicited extension": 217,
  "unsupported compression algorithm": 257,
  "unsupported protocol": 258,
  "wrong certificate type": 383,
  "wrong cipher returned": 261,
  "wrong signature type": 370,
  "wrong version number": 267,
} as const;
export type Reason = keyof typeof REASONS;

/** The words for an alert that came from the other side; OpenSSL's number is 1,000 more than the alert's. */
const HEARD: ReadonlyMap<number, string> = new Map([
  [10, "ssl/tls alert unexpected message"],
  [20, "ssl/tls alert bad record mac"],
  [21, "tlsv1 alert decryption failed"],
  [22, "tlsv1 alert record overflow"],
  [30, "ssl/tls alert decompression failure"],
  [40, "ssl/tls alert handshake failure"],
  [41, "ssl/tls alert no certificate"],
  [42, "ssl/tls alert bad certificate"],
  [43, "ssl/tls alert unsupported certificate"],
  [44, "ssl/tls alert certificate revoked"],
  [45, "ssl/tls alert certificate expired"],
  [46, "ssl/tls alert certificate unknown"],
  [47, "ssl/tls alert illegal parameter"],
  [48, "tlsv1 alert unknown ca"],
  [49, "tlsv1 alert access denied"],
  [50, "tlsv1 alert decode error"],
  [51, "tlsv1 alert decrypt error"],
  [60, "tlsv1 alert export restriction"],
  [70, "tlsv1 alert protocol version"],
  [71, "tlsv1 alert insufficient security"],
  [80, "tlsv1 alert internal error"],
  [86, "tlsv1 alert inappropriate fallback"],
  [90, "tlsv1 alert user cancelled"],
  [100, "tlsv1 alert no renegotiation"],
  [109, "tlsv13 alert missing extension"],
  [110, "tlsv1 unsupported extension"],
  [111, "tlsv1 certificate unobtainable"],
  [112, "tlsv1 unrecognized name"],
  [113, "tlsv1 bad certificate status response"],
  [114, "tlsv1 bad certificate hash value"],
  [115, "tlsv1 alert unknown psk identity"],
  [116, "tlsv13 alert certificate required"],
  [120, "tlsv1 alert no application protocol"],
]);

/** Ends the connection with an alert for the other side, or because that one sent it (`isFromPeer`). */
export class TlsFailure extends Error {
  readonly alert: number;
  readonly reasonNumber: number;
  readonly isFromPeer: boolean;
  constructor(alert: number, reason: Reason | undefined) {
    super(reason ?? HEARD.get(alert) ?? "unknown alert type");
    this.alert = alert;
    this.isFromPeer = reason === undefined;
    this.reasonNumber = reason === undefined ? 1000 + alert : REASONS[reason];
  }
}
/** Ends the connection because the other side said `alert`. */
export const heardAlert = (alert: number): TlsFailure => new TlsFailure(alert, undefined);
