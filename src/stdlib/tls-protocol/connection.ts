// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** One side of a TLS connection: takes and gives bytes, whatever carries them. */
import type { Steps, Wait } from "./channel.js";
import { connect } from "./client.js";
import { TlsFailure } from "./failures.js";
import { ALERT } from "./numbers.js";
import { accept } from "./server.js";
import type { Host, Settings } from "./settings.js";
import { State } from "./state.js";

export class Connection {
  readonly state: State;
  readonly #steps: Steps;
  #waitsFor: Wait | undefined;
  hasStarted = false;
  /** Whether this side said that nothing follows. */
  #isClosed = false;
  #hasFailed = false;

  constructor(isServer: boolean, settings: Settings, host: Host) {
    this.state = new State(isServer, settings, host);
    this.#steps = isServer ? accept(this.state) : connect(this.state);
  }

  start(): void {
    this.hasStarted = true;
    this.state.host.started();
    this.advance();
  }
  /** Bytes of the other side; `advance` works on them. */
  receive(bytes: Uint8Array): void {
    this.state.channel.receive(bytes);
  }
  /** Goes on as far as what came and the program allow. Throws a `TlsFailure` where the connection cannot go on. */
  advance(): void {
    if (!this.hasStarted || this.#hasFailed) return;
    try {
      while (this.#canGoOn()) this.#waitsFor = this.#steps.next().value as Wait;
    } catch (failure) {
      this.#hasFailed = true;
      if (!(failure instanceof TlsFailure)) this.state.channel.sayAlert(ALERT.internalError);
      else if (!failure.isFromPeer) this.state.channel.sayAlert(failure.alert);
      throw failure;
    }
  }
  #canGoOn(): boolean {
    if (this.#waitsFor === undefined) return true;
    if (this.#waitsFor !== "message") return this.#waitsFor();
    const { channel } = this.state;
    while (!channel.hasMessage) if (!channel.takeRecord()) return false;
    return true;
  }

  get outputSize(): number {
    return this.state.channel.outputSize;
  }
  /** Whether nothing can be sent any more. */
  get isOver(): boolean {
    return this.#isClosed || this.#hasFailed;
  }
  get canSend(): boolean {
    return this.state.isDone && !this.isOver;
  }
  /** Data of the program, where that can be sent. */
  send(bytes: Uint8Array): void {
    this.state.channel.sayData(bytes);
  }
  /** Says that nothing follows, once there was a handshake. */
  close(): void {
    if (!this.canSend) return;
    this.#isClosed = true;
    this.state.channel.sayAlert(ALERT.close);
  }
  takeOutput(): Uint8Array[] {
    return this.state.channel.takeOutput();
  }
}
