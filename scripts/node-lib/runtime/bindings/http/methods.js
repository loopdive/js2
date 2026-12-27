// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The methods of a request, in the order of llhttp.
const METHODS =
  "DELETE GET HEAD POST PUT CONNECT OPTIONS TRACE COPY LOCK MKCOL MOVE PROPFIND PROPPATCH SEARCH UNLOCK BIND REBIND " +
  "UNBIND ACL REPORT MKACTIVITY CHECKOUT MERGE M-SEARCH NOTIFY SUBSCRIBE UNSUBSCRIBE PATCH PURGE MKCALENDAR LINK UNLINK " +
  "SOURCE";
const RTSP_METHODS =
  "PRI DESCRIBE ANNOUNCE SETUP PLAY PAUSE TEARDOWN GET_PARAMETER SET_PARAMETER REDIRECT RECORD FLUSH QUERY";
const methods = [...METHODS.split(" "), "QUERY"];
/** By the number that the parser gives a method. */
const allMethods = [...METHODS.split(" "), ...RTSP_METHODS.split(" ")];

module.exports = { allMethods, methods };
