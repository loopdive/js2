// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// `src/node_http2.cc`, with the protocol of `src/stdlib/http2-protocol` in the place of nghttp2.
const { library } = requireBuiltin;
const { constants, nameForErrorCode } = library.internalBinding("http2/constants");
const { setCallbackFunctions } = library.internalBinding("http2/callbacks");
const { nghttp2ErrorString } = library.internalBinding("http2/errors");
const { BIT, FIELD } = library.internalBinding("http2/incoming");
const { Http2Session, sessionState } = library.internalBinding("http2/session");
const settings = library.internalBinding("http2/settings");
const { Http2Stream, streamState } = library.internalBinding("http2/stream");
const { packSettings } = library.internalBinding("http2-protocol/session");

Object.assign(module.exports, {
  sessionState,
  streamState,
  settingsBuffer: settings.settingsBuffer,
  optionsBuffer: settings.optionsBuffer,
  // Only a `PerformanceObserver` for `http2` fills these; js2 has none.
  streamStats: new Float64Array(6),
  sessionStats: new Float64Array(9),
  ...FIELD,
  ...BIT,
  nghttp2ErrorString,
  refreshDefaultSettings: settings.refreshDefaultSettings,
  packSettings: () => requireBuiltin("buffer").Buffer.from(packSettings(settings.takeSettings()).buffer),
  setCallbackFunctions,
  Http2Stream,
  Http2Session,
  nameForErrorCode,
  constants,
});
