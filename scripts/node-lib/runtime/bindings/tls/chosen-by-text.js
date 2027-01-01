// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** The texts by which a program says what its connections may use: suites, groups, ways to sign (OpenSSL's `ssl_ciph.c`, `t1_lib.c`). */
const { library } = requireBuiltin;
const { failure, tlsFailure } = library.internalBinding("crypto/bytes");
const { SCHEMES } = library.internalBinding("tls/schemes");
const { GROUPS } = library.internalBinding("tls-protocol/groups");
const { TLS13 } = library.internalBinding("tls-protocol/numbers");
const { SUITES } = library.internalBinding("tls-protocol/suites");

const NEWER = SUITES.filter(({ version }) => version === TLS13);
const OLDER = SUITES.filter(({ version }) => version !== TLS13);
const noMatch = () => tlsFailure(185, "no cipher match");

/** The words besides its name that a suite answers to. */
function wordsOf({ name, signer }) {
  const [, , cipher] = name.split("-");
  const words = ["ALL", "HIGH", "TLSv1.2", "kEECDH", "kECDHE", "ECDH", "EECDH", "ECDHE", `a${signer.toUpperCase()}`];
  if (signer === "ecdsa") words.push("ECDSA");
  return [name, ...words, ...(cipher === "CHACHA20" ? [cipher] : ["FIPS", "AES", cipher, "AESGCM"])];
}
const WORDS = new Map(OLDER.map((suite) => [suite, wordsOf(suite)]));

/** What a rule does to `list`, of which the program takes those that are `taken`; `found` are the suites it names. */
const RULES = {
  "": (list, found) => moved(list, found.filter((one) => !one.isTaken), true),
  "-": (list, found) => moved(list, found.filter((one) => one.isTaken), false),
  "+": (list, found) => moved(list, found.filter((one) => one.isTaken), true),
  "!": (list, found) => list.filter((one) => !found.includes(one)),
}; // prettier-ignore
/** To the end those that the program takes, the others to the start, so that they come back in their old order. */
function moved(list, found, isTaken) {
  const rest = list.filter((one) => !found.includes(one));
  for (const one of found) one.isTaken = isTaken;
  return isTaken ? [...rest, ...found] : [...found, ...rest];
}
const keySize = ({ suite }) => suite.cipher.keySize;

/** The suites before TLS 1.3 that `text` names, and the level of security where it says one. */
function olderSuites(text) {
  let list = OLDER.map((suite) => ({ suite, isTaken: false }));
  let level;
  // `ALL@SECLEVEL=0` needs nothing between its two rules.
  for (const [index, rule] of text.split(/[:,; ]+|(?=@)/).entries()) {
    const [, sign, names] = /^([-+!]?)(.*)$/s.exec(rule);
    const wanted = /^@SECLEVEL=([0-5])$/.exec(names)?.[1];
    if (wanted !== undefined) level = Number(wanted);
    else if (names === "@STRENGTH") list = list.toSorted((one, other) => keySize(other) - keySize(one));
    else if (names.startsWith("@")) throw tlsFailure(280, "invalid command");
    else {
      const words = names === "DEFAULT" && index === 0 ? ["ALL"] : names.split("+");
      const found = list.filter(({ suite }) => words.every((word) => WORDS.get(suite).includes(word)));
      list = RULES[sign](list, found);
    }
  }
  const suites = list.filter(({ isTaken }) => isTaken).map(({ suite }) => suite);
  if (suites.length === 0 && text !== "") throw noMatch();
  return { suites, level };
}

/** Those of TLS 1.3, by their names alone. */
function newerSuites(text) {
  const suites = text.split(":").flatMap((name) => NEWER.filter((suite) => suite.name === name));
  if (suites.length === 0) throw noMatch();
  return [...new Set(suites)];
}

/** What `find` answers for each part of a list; a part with "?" in front may be unknown. */
function allNamed(text, find, refusal) {
  const found = text.split(":").flatMap((part) => {
    const isOptional = part.startsWith("?");
    const one = find(isOptional ? part.slice(1) : part);
    if (one === undefined && !isOptional) throw refusal();
    return one ?? [];
  });
  if (found.length === 0) throw refusal();
  return [...new Set(found)];
}
const operationFailed = (text) => () => failure(new Error(text), "ERR_CRYPTO_OPERATION_FAILED");

/** Two groups can have names that differ only in how they are written. */
const groupsNamed = (text) =>
  text === "auto"
    ? GROUPS
    : allNamed(
        text,
        (name) => GROUPS.find(({ names }) => names.some((one) => one.toLowerCase() === name.toLowerCase())),
        operationFailed("Failed to set ECDH curve"),
      );
const schemesNamed = (text) =>
  allNamed(
    text,
    (name) => SCHEMES.find((scheme) => scheme.name === name || scheme.words.includes(name)),
    () => failure(new Error("Failed to set sigalgs"), "ERR_CRYPTO_OPERATION_FAILED"),
  );

module.exports = { NEWER, OLDER, groupsNamed, newerSuites, olderSuites, schemesNamed };
