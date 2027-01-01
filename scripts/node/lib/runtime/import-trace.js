// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Keep the original request and caller URL, including on repeated loads.
module.exports = function importTrace(tracingChannel) {
  const channel = tracingChannel("module.import");
  return function traceImport(url, parentURL, load) {
    return channel.tracePromise(load, { __proto__: null, parentURL, url });
  };
};
