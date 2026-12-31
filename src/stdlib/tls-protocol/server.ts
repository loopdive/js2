// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The server's side up to the point where the version is known. */
import { fillRandomly } from "../cryptography/random.js";
import type { Steps } from "./channel.js";
import { hearHello } from "./choices.js";
import { readExtension, readServerName } from "./extensions.js";
import { TlsFailure } from "./failures.js";
import type { ClientHello } from "./messages.js";
import { FALLBACK } from "./messages.js";
import { ALERT, EXTENSION, TLS12, TLS13 } from "./numbers.js";
import { answer12 } from "./server12.js";
import { answer13 } from "./server13.js";
import type { State } from "./state.js";
import { waitFor } from "./state.js";

/** Stands among the suites of a client that tries again with an older version, after a newer one did not work. */
const TRIES_OLDER = 0x5600;

export function* accept(state: State): Steps {
  const [message, hello] = yield* hearHello(state);
  state.clientRandom.set(hello.random);
  state.serverName = readExtension(hello.extensions, EXTENSION.serverName, readServerName);
  yield* waitFor(state.host.helloCame(hello, state.serverName));
  state.isStatusWanted = hello.extensions.has(EXTENSION.status);
  const { oldest, newest } = state.settings;
  const version = versionsOf(hello)
    .filter((one) => one >= oldest && one <= newest)
    .reduce((best, one) => Math.max(best, one), 0);
  if (version === 0) throw new TlsFailure(ALERT.protocolVersion, "unsupported protocol");
  if (version < newest && hello.suites.includes(TRIES_OLDER))
    throw new TlsFailure(ALERT.inappropriateFallback, "inappropriate fallback");
  state.channel.version = version;
  fillRandomly(state.serverRandom);
  if (version < newest) state.serverRandom.set(FALLBACK, 32 - FALLBACK.length);
  yield* version === TLS13 ? answer13(state, hello, message) : answer12(state, hello, message);
}

const versionsOf = ({ extensions, version }: ClientHello): number[] =>
  readExtension(extensions, EXTENSION.versions, (reader) => reader.inside(1).all((one) => one.number(2))) ?? [
    Math.min(version, TLS12),
  ];
