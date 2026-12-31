// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
const { library } = requireBuiltin;
// `http2` loads Node's files over it. A program without a secure connection holds none, and only their names.
const load = () => library.internalBinding("tls/wrap");
const { TLSWrap } = library.hasBinding("tls/wrap")
  ? load()
  : {
      TLSWrap: class {
        constructor() {
          load();
        }
      },
    };

module.exports = {
  TLSWrap,
  wrap: (below, context, isServer, isBelowBusy) => new TLSWrap(below, context, isServer, isBelowBusy),
  HAVE_SSL_TRACE: false,
};
