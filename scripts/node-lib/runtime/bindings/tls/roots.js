// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The certificates that every program trusts, until it names others (`src/crypto/crypto_context.cc`). */
const { library } = requireBuiltin;
const { failure, opensslFailure } = library.internalBinding("crypto/bytes");
const { TrustStore } = library.internalBinding("crypto/certificate-trust");
const { certificatesIn } = library.internalBinding("crypto/certificates");
const { base64Of } = library.internalBinding("crypto/key-texts");
const { equalBytes } = library.internalBinding("cryptography/equal-bytes");
const { bytesOfText } = library.internalBinding("cryptography/number-bytes");
const { writePem } = library.internalBinding("cryptography/pem");
/** By Mozilla, as Node has them. */
const bundled = () => library.internalBinding("tls/bundled-roots").BUNDLED_ROOTS;

const pemOf = ({ bytes }) => writePem("CERTIFICATE", base64Of(bytes, "base64"));

let extra;
/** Those in the file that the environment names. */
function extraRoots() {
  const { env, stderr } = library.process;
  const path = env.NODE_EXTRA_CA_CERTS;
  if (!path) return [];
  try {
    extra ??= certificatesIn(requireBuiltin("fs").readFileSync(path));
  } catch (error) {
    stderr.write(`Warning: Ignoring extra certs from \`${path}\`, load failed: ${error.message}\n`);
    extra = [];
  }
  return extra;
}

/** Reads its certificates only when somebody looks for one. */
class RootStore extends TrustStore {
  #load;
  constructor(load) {
    super();
    this.#load = load;
  }
  issuersNamed(key) {
    const certificates = this.#load?.() ?? [];
    this.#load = undefined;
    for (const certificate of certificates) this.add(certificate);
    return super.issuersNamed(key);
  }
}
let own;
const usualStore = () =>
  new RootStore(() => [...bundled().flatMap((text) => certificatesIn(bytesOfText(text))), ...extraRoots()]);
let store = usualStore();

/** From now on the certificates in `texts` are the only ones. */
function resetRootCertStore(texts) {
  const refuse = () => {
    throw opensslFailure("0480000D", "PEM routines", "ASN1 lib", "PEM_");
  };
  const certificates = texts.flatMap((text) => certificatesIn(text, refuse));
  if (texts.length > 0 && certificates.length === 0)
    throw failure(new Error("No valid certificates found in the provided array"), "ERR_CRYPTO_OPERATION_FAILED");
  own = certificates.filter((one, place) => place === certificates.findIndex(({ bytes }) => equalBytes(bytes, one.bytes))); // prettier-ignore
  store = new RootStore(() => own);
}

module.exports = {
  rootStore: () => store,
  resetRootCertStore,
  getBundledRootCertificates: () => [...bundled()],
  getExtraCACertificates: () => extraRoots().map(pemOf),
  getUserRootCertificates: () => own.map(pemOf),
  /** A sandboxed program sees no such store. */
  getSystemCACertificates: () => [],
};
