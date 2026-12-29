// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Load the hooks on first use, after the filesystem binding itself has finished loading.
const { library } = requireBuiltin;
const hooks = () => requireBuiltin("internal/async_hooks");

class FSReqBase {
  #id;
  #trigger;
  #provider;

  constructor(type, promise) {
    if (promise !== undefined) this.promise = promise;
    const async = hooks();
    this.#id = async.newAsyncId();
    this.#trigger = async.getDefaultTriggerAsyncId();
    this.#provider = library.loadedBindings.async_wrap.exports.Providers[type];
    async.emitInit(this.#id, type, this.#trigger, this);
  }

  getAsyncId() {
    return this.#id;
  }
  getProviderType() {
    return this.#provider;
  }

  /** The operation settles its promise or calls oncomplete with this request as the current resource. */
  static complete(request, finish) {
    const { complete } = library.internalBinding("timers");
    const id = request.#id;
    const async = hooks();
    complete(() => {
      async.emitBefore(id, request.#trigger, request);
      try {
        finish();
      } catch (error) {
        // Exception capture must see the current request before the after hook exits its domain.
        library.internalBinding("errors").triggerUncaughtException(error, false);
      } finally {
        async.emitAfter(id);
        async.emitDestroy(id);
      }
    });
  }
}

class FSReqCallback extends FSReqBase {
  constructor() {
    super("FSREQCALLBACK");
  }
}

class FSReqPromise extends FSReqBase {
  constructor(promise) {
    super("FSREQPROMISE", promise);
  }
}

module.exports = { FSReqCallback, FSReqPromise, complete: FSReqBase.complete };
