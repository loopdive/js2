// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// The head of a request, read in one go where nothing about it is unusual.
const { NOT_IN_HEADER, NOT_IN_TOKEN } = requireBuiltin("lean/http/errors");

/** The methods that are read here; another one takes the strict parser, which knows them all. */
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]);
const VERSION = " HTTP/1.1\r\n";
const NOT_IN_URL = /[^\x21-\x7e]/;
/** Node takes 16 KiB, and then answers 431. */
const LARGEST = 16000;
const MOST_HEADERS = 1000;
/** A longer number could be beyond the exact ones. */
const MOST_DIGITS = 15;

function Head(method, url, rawHeaders, major, minor) {
  this.method = method;
  this.url = url;
  this.rawHeaders = rawHeaders;
  this.major = major;
  this.minor = minor;
  this.keepsAlive = true;
  /** The length of the body, or -1 where the strict parser reads it. */
  this.length = 0;
  /** Where the body starts. */
  this.end = 0;
  this.expects = "";
}

const isBlank = (unit) => unit === 32 || unit === 9;

/** Whether a value is only digits, not too many. */
function isLength(value) {
  if (value.length === 0 || value.length > MOST_DIGITS) return false;
  for (let at = 0; at < value.length; at++) {
    const unit = value.charCodeAt(at);
    if (unit < 48 || unit > 57) return false;
  }
  return true;
}

/**
 * The head that `bytes` start with, or undefined where the strict parser has to look at it: because it goes on in the
 * next bytes, is wrong or has something rare. So nothing is refused here, and nothing doubtful is taken.
 */
function readHead(bytes) {
  const input = "" + bytes;
  const space = input.indexOf(" ");
  const method = space > 0 && space < 8 ? input.slice(0, space) : "";
  if (!METHODS.has(method) || input.charCodeAt(space + 1) !== 47) return undefined;
  let at = input.indexOf(" ", space + 1);
  if (at < 0 || input.slice(at, at + VERSION.length) !== VERSION) return undefined;
  const url = input.slice(space + 1, at);
  if (NOT_IN_URL.test(url)) return undefined;
  const rawHeaders = [];
  const head = new Head(method, url, rawHeaders, 1, 1);
  at += VERSION.length;
  let hasHost = false;
  let hasLength = false;
  for (;;) {
    const lineEnd = input.indexOf("\r", at);
    if (lineEnd < 0 || lineEnd > LARGEST || input.charCodeAt(lineEnd + 1) !== 10) return undefined;
    if (lineEnd === at) break;
    const colon = input.indexOf(":", at);
    if (colon <= at || colon > lineEnd) return undefined;
    const name = input.slice(at, colon);
    let from = colon + 1;
    while (from < lineEnd && isBlank(input.charCodeAt(from))) from++;
    let end = lineEnd;
    while (end > from && isBlank(input.charCodeAt(end - 1))) end--;
    const value = input.slice(from, end);
    at = lineEnd + 2;
    // A line that starts with a blank goes on with the value before it; its name is no token.
    if (NOT_IN_TOKEN.test(name) || NOT_IN_HEADER.test(value)) return undefined;
    rawHeaders.push(name, value);
    switch (name.length) {
      case 4:
        hasHost = hasHost || name.toLowerCase() === "host";
        break;
      case 6:
        if (name.toLowerCase() === "expect") return undefined;
        break;
      case 7:
        if (name.toLowerCase() === "upgrade") return undefined;
        break;
      case 10:
        if (name.toLowerCase() === "connection") {
          const wish = value.toLowerCase();
          if (wish === "close") head.keepsAlive = false;
          else if (wish !== "keep-alive") return undefined;
        }
        break;
      case 14:
        if (name.toLowerCase() === "content-length") {
          if (hasLength || !isLength(value)) return undefined;
          hasLength = true;
          head.length = Number(value);
        }
        break;
      case 16:
        if (name.toLowerCase() === "proxy-connection") return undefined;
        break;
      case 17:
        if (name.toLowerCase() === "transfer-encoding") return undefined;
        break;
    }
  }
  if (!hasHost || rawHeaders.length > 2 * MOST_HEADERS) return undefined;
  head.end = at + 2;
  return head;
}

module.exports = { Head, readHead };
