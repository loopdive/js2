// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// A Node built without ICU, inspector, tracing and OpenSSL: js2 has none of them.
module.exports = {
  bits: 64,
  // None is set: Node then takes `en-US`.
  getDefaultLocale: () => undefined,
  hasInspector: false,
  hasIntl: false,
  hasNodeOptions: false,
  hasOpenSSL: false,
  hasTracing: false,
  fipsMode: false,
  isDebugBuild: false,
  noBrowserGlobals: false,
  openSSLIsBoringSSL: false,
};
absentValues(module.exports, ["hasSmallICU"]);
