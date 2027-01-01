// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// PING and SETTINGS frames, which the other end confirms in their order (`Http2Ping`, `Http2Settings`).
const { library } = requireBuiltin;
const { currentFrame, call } = library.internalBinding("callback_scope");
const now = () => requireBuiltin("internal/perf/utils").now();

module.exports.Questions = class Questions {
  #most;
  #waiting = [];
  constructor(most) {
    this.#most = most;
  }
  /** False where too many wait already, which `callback` hears too. */
  ask(callback, send) {
    const question = { callback, frame: currentFrame(), startedAt: now() };
    if (this.#waiting.length === this.#most) {
      this.#end(question, false);
      return false;
    }
    send();
    this.#waiting.push(question);
    return true;
  }
  /** False where nobody has asked. */
  answer(payload) {
    const question = this.#waiting.shift();
    if (question !== undefined) this.#end(question, true, payload);
    return question !== undefined;
  }
  /** Those that nobody will answer any more; each has to be called with nothing. */
  cancel() {
    return this.#waiting.splice(0).map((question) => () => this.#end(question, false));
  }
  #end({ callback, frame, startedAt }, isAnswered, payload) {
    call(frame, callback, undefined, isAnswered, now() - startedAt, payload);
  }
};
