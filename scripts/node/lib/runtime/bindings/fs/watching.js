// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** `fs.watch` and `fs.watchFile` on the files of `files.js`, which says of each change to them (`watchers`). */
const { library } = requireBuiltin;
const files = library.internalBinding("fs/files");
const { encoded } = library.internalBinding("fs/answers");
const { HandleWrap } = library.internalBinding("handle_wrap");
const uv = library.internalBinding("uv");

/** The node at `path`, or the number of the error that keeps from it. */
function nodeAt(path) {
  try {
    return files.stat(path);
  } catch (reason) {
    return uv[`UV_${reason.code}`];
  }
}

/** `src/fs_event_wrap.cc` on what inotify reports: one event for changes of the same kind in a row. */
module.exports.FSEvent = class FSEvent extends HandleWrap {
  node;
  #name;
  #encoding;
  #last;

  get initialized() {
    return this.node !== undefined && !this.isClosing;
  }
  start(path, isPersistent, isRecursive, encoding) {
    if (files.watchers === undefined) return uv.UV_ENOSYS;
    const node = nodeAt(path);
    if (typeof node === "number") return node;
    this.node = node;
    this.#name = files.realpath(path).split("/").at(-1);
    this.#encoding = encoding;
    this.setActive(true);
    if (!isPersistent) this.unref();
    files.watchers.add(this);
    return 0;
  }
  /** `kind` happened to `node`, or in the directory `node` to its entry `name`. */
  notice(node, kind, name = this.#name) {
    if (node !== this.node || this.#last === `${kind} ${name}`) return;
    this.#last = `${kind} ${name}`;
    library.internalBinding("timers").complete(() => {
      this.#last = undefined;
      if (!this.isClosing) this.onchange(0, kind, encoded(name, this.#encoding));
    });
  }
  close(callback) {
    files.watchers.delete(this);
    super.close(callback);
  }
};

const FIELD_COUNT = 18;
const isSame = (one, other) => one.every((field, index) => field === other[index]);

/** `src/node_stat_watcher.cc`: looks at the path every so many milliseconds. */
module.exports.StatWatcher = class StatWatcher extends HandleWrap {
  #isBigint;
  #path;
  #last;
  #lastError = 0;
  #timer;

  constructor(isBigint) {
    super();
    this.#isBigint = isBigint;
  }
  start(path, interval) {
    this.#path = path;
    this.setActive(true);
    const { setSystemTimer } = library.internalBinding("timers");
    const look = () => {
      this.#timer = setSystemTimer(look, Math.max(interval, 1));
      this.#look();
    };
    this.#timer = setSystemTimer(look, 0);
    return 0;
  }
  #look() {
    const node = nodeAt(this.#path);
    const error = typeof node === "number" ? node : 0;
    const Fields = this.#isBigint ? BigInt64Array : Float64Array;
    const none = new Fields(FIELD_COUNT);
    const stats = error ? none : files.statsOf(node, this.#isBigint);
    // The first look only learns what is there.
    const before = this.#last ?? (error ? none : stats);
    this.#last = stats;
    if (error === this.#lastError && isSame(stats, before)) return;
    this.#lastError = error;
    const both = new Fields(2 * FIELD_COUNT);
    both.set(stats);
    both.set(before, FIELD_COUNT);
    this.onchange(error, both);
  }
  close(callback) {
    library.internalBinding("timers").clearSystemTimer(this.#timer);
    super.close(callback);
  }
};
