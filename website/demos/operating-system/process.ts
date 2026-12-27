// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10099) A program that runs. One with `main` runs once, and one with `frame` draws picture after picture. What such a
 * program remembers is a value that it hands over with each picture, not a part of its memory. So another build of it,
 * or an edited one, goes on where this one was.
 */
import type { Operation } from "./crossing.js";
import { type Build, Instance } from "./instance.js";
import type { Files } from "./linker.js";
import { describe, type Grants, isGranted, NEEDS } from "./permissions.js";

export type Order =
  | {
      readonly start: Build;
      readonly files: Files;
      readonly grants: Grants;
      readonly args: readonly string[];
      readonly input: string;
      readonly isWindow: boolean;
    }
  | { readonly swap: Build; readonly version: number }
  | { readonly files: Files; readonly grants: Grants };

export type Report =
  | { readonly printed: string }
  | { readonly refused: string }
  | { readonly wrote: string; readonly text: string }
  | { readonly answer: string }
  | { readonly error: string }
  /** The new version took over, or did not because of an error. */
  | { readonly swapped: number; readonly error?: string }
  /** `time` is how long the program took for it, in milliseconds. */
  | { readonly screen: string; readonly time: number };

/** The shortest time from one picture to the next, in milliseconds. */
const PACE = 40;

export class Process {
  private files: Map<string, string> = new Map();
  private grants: Grants = {};
  private running!: Instance;
  private next: unknown;

  constructor(private readonly report: (report: Report) => void) {}

  follow(order: Order): void {
    if ("files" in order) {
      this.files = new Map(Object.entries(order.files));
      this.grants = order.grants;
    }
    if ("start" in order) this.start(order);
    if ("swap" in order) this.swap(order);
  }

  private start({ start, args, input, isWindow }: Extract<Order, { start: unknown }>): void {
    this.running = this.instanceOf(start);
    try {
      if (isWindow) {
        this.draw(this.running);
        setTimeout(this.tick, PACE);
      } else this.report({ answer: String(this.running.call("main", args, input) ?? "") });
    } catch (error) {
      this.report({ error: messageOf(error) });
    }
  }

  /** The new version draws the next picture. If it cannot, the old one goes on. */
  private swap({ swap, version }: Extract<Order, { swap: unknown }>): void {
    try {
      const next = this.instanceOf(swap);
      this.draw(next);
      this.running = next;
      this.report({ swapped: version });
    } catch (error) {
      this.report({ swapped: version, error: messageOf(error) });
    }
  }

  private readonly tick = (): void => {
    const started = performance.now();
    try {
      this.draw(this.running);
    } catch (error) {
      this.report({ error: messageOf(error) });
      return;
    }
    setTimeout(this.tick, Math.max(0, PACE - (performance.now() - started)));
  };

  private draw(instance: Instance): void {
    const started = performance.now();
    const picture = instance.call("frame", ...(this.next === undefined ? [] : [this.next]));
    const time = performance.now() - started;
    if (!isPicture(picture)) throw new TypeError("frame has to return { next, screen }");
    this.next = picture.next;
    this.report({ screen: picture.screen, time });
  }

  private instanceOf(build: Build): Instance {
    return new Instance(build, {
      perform: (caller, operation, args) => this.perform(caller, operation, args),
      print: (printed) => this.report({ printed }),
    });
  }

  private perform(caller: string, operation: Operation, args: readonly unknown[]) {
    const permission = NEEDS[operation];
    if (!isGranted(this.grants, caller, permission)) {
      const refused = `${caller} may not ${describe(operation, args)}`;
      this.report({ refused });
      throw new Error(refused);
    }
    const path = String(args[0]);
    switch (operation) {
      case "list":
        return [...this.files.keys()].sort();
      case "now":
        return Date.now();
      case "read": {
        const text = this.files.get(path);
        if (text === undefined) throw new Error(`there is no file ${path}`);
        return text;
      }
      case "write": {
        const text = String(args[1]);
        this.files.set(path, text);
        this.report({ wrote: path, text });
        return undefined;
      }
    }
  }
}

const isPicture = (value: unknown): value is { next: unknown; screen: string } =>
  typeof value === "object" && value !== null && "screen" in value && typeof value.screen === "string";

const messageOf = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);
