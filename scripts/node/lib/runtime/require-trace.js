// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Node checks the id before wrapModuleLoad. traceSync owns the context
// throughout a load, including an exception or an immediate cache hit.
module.exports = function requireTrace(tracingChannel) {
  const channel = tracingChannel("module.require");
  return function trace(id, parent, request) {
    if (typeof id !== "string" || !id || !channel.hasSubscribers) return request(id);
    return channel.traceSync(request, { __proto__: null, parentFilename: parent.filename, id }, undefined, id);
  };
};
