// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The certificates of a connection, as Node shows them, and whether that of the other side is to be trusted. */
const { library } = requireBuiltin;
const { readCertificate } = library.internalBinding("certificates/certificate");
const { CHAIN_FAILURES } = library.internalBinding("certificates/chain-failures");
const { keyOf } = library.internalBinding("certificates/names");
const { canHaveIssued } = library.internalBinding("certificates/usage");
const { verify } = library.internalBinding("crypto/certificate-trust");
const { legacyOf, nativeOf, readable } = library.internalBinding("crypto/certificates");

/** Those that Node has no name for. */
const UNNAMED = new Set(
  Object.keys(CHAIN_FAILURES).filter((name) =>
    /^(EE_|CA_(KEY|MD)|KEYUSAGE|UNHANDLED|PROXY|PERMITTED|EXCLUDED|SUBTREE|UNSUPPORTED)/.test(name),
  ),
);
const ADVISED = ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT", "UNABLE_TO_GET_ISSUER_CERT"];
const ADVICE = "; if the root CA is installed locally, try running Node.js with --use-system-ca";

const hasIssued = (issuer, certificate) => readable(() => canHaveIssued(issuer, certificate)) === true;

/** From the certificate up: with those that came with it, then with those that the program trusts. */
function issuersOf([certificate, ...given], store) {
  const line = [certificate];
  const isNew = (one) => !line.includes(one);
  for (;;) {
    const last = line.at(-1);
    const known = [...given, ...store.issuersNamed(keyOf(last.issuer))];
    const issuer = hasIssued(last, last) ? undefined : known.find((one) => isNew(one) && hasIssued(one, last));
    if (issuer === undefined) return line;
    line.push(issuer);
  }
}

/** The object that TLS has always answered, on request with those of the issuers. */
function legacyPeer(chain, store, isDetailed) {
  if (chain.length === 0) return undefined;
  if (!isDetailed) return legacyOf(chain[0]);
  const line = issuersOf(chain, store);
  const objects = line.map(legacyOf);
  objects.forEach((object, place) => (object.issuerCertificate = objects[place + 1]));
  if (hasIssued(line.at(-1), line.at(-1))) objects.at(-1).issuerCertificate = objects.at(-1);
  return objects[0];
}
const nativePeer = (chain, store) =>
  chain.length === 0
    ? undefined
    : issuersOf(chain, store).reduceRight((issuer, certificate) => nativeOf(certificate, issuer), undefined);

/** What speaks against the other side: empty for nothing. */
const verdictOn = (chain, trust) => verify(chain, trust).failure ?? "";
/** The same as an error, null for nothing. */
function errorOf(failure) {
  if (failure === "") return null;
  const error = new Error(CHAIN_FAILURES[failure] + (ADVISED.includes(failure) ? ADVICE : ""));
  return Object.assign(error, { code: UNNAMED.has(failure) ? "UNSPECIFIED" : failure });
}

const readChain = (chain) => chain.map(readCertificate);

module.exports = { errorOf, legacyPeer, nativePeer, readChain, verdictOn };
