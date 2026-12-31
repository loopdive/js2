// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const { library } = requireBuiltin;
const classOrRefusal = library.internalBinding("tls/class-or-refusal");
const TLSWrap = classOrRefusal("tls/wrap", () => library.internalBinding("tls/wrap").TLSWrap);

module.exports = {
  TLSWrap,
  wrap: (below, context, isServer, isBelowBusy) => new TLSWrap(below, context, isServer, isBelowBusy),
  HAVE_SSL_TRACE: false,
};
