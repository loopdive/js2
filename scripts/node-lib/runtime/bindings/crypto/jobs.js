// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The work that Node gives to another thread (`CryptoJob` in `src/crypto/crypto_util.h`): here it has its turn at once. */
const [kCryptoJobAsync, kCryptoJobSync, kCryptoJobWebCrypto] = [0, 1, 2];

/** What WebCrypto says of any work that failed. */
function refusal(cause) {
  const text = "The operation failed for an operation-specific reason";
  return requireBuiltin("internal/util").lazyDOMException(text, { name: "OperationError", cause });
}

class Job {
  #mode;
  #work;
  /** `work` answers the outcome or throws. */
  constructor(mode, work) {
    this.#mode = mode;
    this.#work = work;
  }
  #outcome() {
    try {
      return [undefined, this.#work()];
    } catch (error) {
      return [error, undefined];
    }
  }
  run() {
    const outcome = this.#outcome();
    if (this.#mode === kCryptoJobSync) return outcome;
    const { complete } = requireBuiltin.library.internalBinding("timers");
    if (this.#mode === kCryptoJobAsync) return complete(() => this.ondone(...outcome));
    const [error, value] = outcome;
    return new Promise((resolve, reject) => complete(() => (error ? reject(refusal(error)) : resolve(value))));
  }
}

module.exports = { Job, kCryptoJobAsync, kCryptoJobSync, kCryptoJobWebCrypto };
