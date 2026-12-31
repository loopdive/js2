// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What comes after the handshake of TLS 1.2: only the wish for another one, which js2 does not do. */
import type { Steps } from "./channel.js";
import { TlsFailure } from "./failures.js";
import { ALERT, MESSAGE } from "./numbers.js";
import type { State } from "./state.js";

export function* refuseAnother({ channel, isServer }: State): Steps {
  for (;;) {
    const { kind } = yield* channel.next();
    if (kind !== (isServer ? MESSAGE.clientHello : MESSAGE.helloRequest))
      throw new TlsFailure(ALERT.unexpectedMessage, "unexpected message");
    channel.sayAlert(ALERT.noRenegotiation);
  }
}
