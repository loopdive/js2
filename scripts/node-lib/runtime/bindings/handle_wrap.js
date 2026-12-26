// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/**
 * What the program waits on without a time at which it ends (`HandleWrap` in `src/handle_wrap.cc`): a socket, a file
 * that is watched. While one is active and has its reference, the program goes on.
 */
const { setHandleActive, completer } = requireBuiltin.library.internalBinding("timers");
let lastAsyncId = 0;

module.exports.HandleWrap = class HandleWrap {
  #isActive = false;
  #hasReference = true;
  #isClosing = false;
  #asyncId = --lastAsyncId;
  /** For the classes below this one: calls its argument later, with the stores this handle was made with. */
  complete = completer();

  #update() {
    setHandleActive(this, this.#isActive && this.#hasReference);
  }
  /** For the classes below this one. */
  setActive(isActive) {
    this.#isActive = isActive && !this.#isClosing;
    this.#update();
  }
  get isClosing() {
    return this.#isClosing;
  }
  /** Calls the program's function `name` of this handle, unless it closes before its turn comes. */
  report(name, ...args) {
    this.complete(() => {
      if (!this.#isClosing) this[name](...args);
    });
  }
  getAsyncId() {
    return this.#asyncId;
  }
  hasRef() {
    return this.#hasReference && !this.#isClosing;
  }
  ref() {
    this.#hasReference = true;
    this.#update();
  }
  unref() {
    this.#hasReference = false;
    this.#update();
  }
  close(callback) {
    if (this.#isClosing) return;
    this.#isClosing = true;
    this.setActive(false);
    this.complete(() => callback?.call(this));
  }
};
