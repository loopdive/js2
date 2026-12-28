// The system for a command that js2 compiled for WASI 0.1: its files are in memory, and so are the clients of its server.
// A page has no files, and cannot open a port.

const ERRNO = {
  again: 6,
  badDescriptor: 8,
  exists: 20,
  isFolder: 31,
  notFound: 44,
  noCall: 52,
  notFolder: 54,
  readOnly: 69,
};
const TYPE = { terminal: 2, folder: 3, file: 4, socket: 6 };
const OPEN = { create: 1, folder: 2, exclusive: 4, truncate: 8 };
const FD_WRITE = 1n << 6n;
const CLOCK = 0;
const [ROOT, LISTENER] = [3, 4];

/** What ends a program from within a call of its host. */
class Exit {
  constructor(code) {
    this.code = code;
  }
}
/** What a call answers instead of 0. */
class Refusal {
  constructor(errno) {
    this.errno = errno;
  }
}
const refuse = (reason) => {
  throw new Refusal(ERRNO[reason]);
};

const joined = (parts) => {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};

/** A file of `files` that is open. Its content grows by doubling, or many small writes would copy it each time. */
class OpenFile {
  type = TYPE.file;
  at = 0;
  constructor(file, readOnly) {
    this.readOnly = readOnly;
    this.file = file;
  }
  read(length, from = this.at) {
    const bytes = this.file.bytes.subarray(from, Math.min(from + length, this.file.size));
    this.at = from + bytes.length;
    return bytes;
  }
  write(bytes, from = this.at) {
    if (this.readOnly) refuse("readOnly");
    const { file } = this;
    const end = from + bytes.length;
    if (end > file.bytes.length) {
      const larger = new Uint8Array(Math.max(end, 2 * file.bytes.length));
      larger.set(file.bytes);
      file.bytes = larger;
    }
    file.bytes.set(bytes, from);
    file.size = Math.max(file.size, end);
    this.at = end;
  }
}

/** A client that sends one request and keeps what it gets until the server closes the connection. */
class Client {
  type = TYPE.socket;
  answer = [];
  isClosed = false;
  constructor(request) {
    this.request = request;
  }
  get isReadable() {
    return this.request.length > 0 || this.isClosed;
  }
  read(length) {
    if (!this.isReadable) refuse("again");
    const bytes = this.request.subarray(0, length);
    this.request = this.request.subarray(length);
    return bytes;
  }
  write(bytes) {
    this.answer.push(bytes);
  }
  close() {
    this.isClosed = true;
  }
}

/** The socket on which a server listens. Each client comes when the one before it has its whole answer. */
class Listener {
  type = TYPE.socket;
  accepted = 0;
  constructor(requests) {
    this.clients = requests.map((request) => new Client(request));
  }
  get isWaiting() {
    return this.accepted > 0 && !this.clients[this.accepted - 1].isClosed;
  }
  get isReadable() {
    return this.accepted < this.clients.length && !this.isWaiting;
  }
  get isDone() {
    return this.accepted === this.clients.length && !this.isWaiting;
  }
  accept() {
    return this.isReadable ? this.clients[this.accepted++] : refuse("again");
  }
}

/** Folders are there as soon as a file is in them. */
class Files {
  #files;
  constructor(files, readOnly) {
    this.readOnly = readOnly;
    this.#files = new Map(Object.entries(files).map(([path, bytes]) => [path, { bytes, size: bytes.length }]));
  }
  contents() {
    return Object.fromEntries([...this.#files].map(([path, { bytes, size }]) => [path, bytes.slice(0, size)]));
  }
  /** The names in the folder `path`, each with its type. */
  entries(path) {
    const start = path && `${path}/`;
    const below = [...this.#files.keys()].filter((each) => each.startsWith(start));
    return new Map(
      below.map((each) => {
        const [name, ...rest] = each.slice(start.length).split("/");
        return [name, rest.length > 0 ? TYPE.folder : TYPE.file];
      }),
    );
  }
  /** What is at `path`, as `type` and `size`. */
  at(path) {
    const file = this.#files.get(path);
    if (file) return { type: TYPE.file, size: file.size };
    return path === "" || this.entries(path).size > 0 ? { type: TYPE.folder, size: 0 } : refuse("notFound");
  }
  open(path, how, rights) {
    if (this.readOnly && (how & (OPEN.create | OPEN.truncate) || rights & FD_WRITE)) refuse("readOnly");
    if (!this.#files.has(path)) {
      const isFolder = path === "" || this.entries(path).size > 0;
      if (isFolder) return how & OPEN.create ? refuse("isFolder") : { type: TYPE.folder, path };
      if (!(how & OPEN.create)) refuse("notFound");
      this.#files.set(path, { bytes: new Uint8Array(0), size: 0 });
    } else if (how & OPEN.folder) refuse("notFolder");
    else if (how & OPEN.exclusive) refuse("exists");
    const file = this.#files.get(path);
    if (how & OPEN.truncate) file.size = 0;
    return new OpenFile(file, this.readOnly);
  }
}

/** `parts` of the path that stay below the root. */
const normalized = (path) =>
  path
    .split("/")
    .reduce((parts, part) => (part === ".." ? parts.slice(0, -1) : [...parts, part]), [])
    .filter((part) => part !== "" && part !== ".")
    .join("/");

/** The calls of WASI. `memory` answers the one of the program. */
function callsOf({ memory, files, descriptors, texts }) {
  const view = () => new DataView(memory().buffer);
  const bytesAt = (at, length) => new Uint8Array(memory().buffer, at, length);
  const store32 = (at, value) => view().setUint32(at, value, true);
  const store64 = (at, value) => view().setBigUint64(at, BigInt(value), true);
  const opened = (id) => descriptors.get(id) ?? refuse("badDescriptor");
  const pathAt = (at, length) => normalized(new TextDecoder().decode(bytesAt(at, length)));
  const add = (descriptor, out) => {
    let id = LISTENER + 1;
    while (descriptors.has(id)) id++;
    descriptors.set(id, descriptor);
    store32(out, id);
  };
  const vectors = (at, count) =>
    Array.from({ length: count }, (_, i) =>
      bytesAt(view().getUint32(at + 8 * i, true), view().getUint32(at + 8 * i + 4, true)),
    );
  const read = (id, at, count, out, from) => {
    let size = 0;
    for (const room of vectors(at, count)) {
      const bytes = opened(id).read(room.length, from === undefined ? undefined : Number(from) + size);
      room.set(bytes);
      size += bytes.length;
      if (bytes.length < room.length) break;
    }
    store32(out, size);
  };
  const write = (id, at, count, out, from) => {
    const bytes = joined(vectors(at, count));
    opened(id).write(bytes, from === undefined ? undefined : Number(from));
    store32(out, bytes.length);
  };
  const describe = ({ type, size }, out) => {
    bytesAt(out, 64).fill(0);
    view().setUint8(out + 16, type);
    store64(out + 32, size);
  };
  const list = (items, pointers, at) => {
    for (const [index, item] of items.entries()) {
      store32(pointers + 4 * index, at);
      bytesAt(at, item.length).set(item);
      at += item.length;
    }
  };
  const listSizes = (items, count, size) => {
    store32(count, items.length);
    store32(size, joined(items).length);
  };

  return {
    args_sizes_get: (count, size) => listSizes(texts.args, count, size),
    args_get: (pointers, at) => list(texts.args, pointers, at),
    environ_sizes_get: (count, size) => listSizes(texts.env, count, size),
    environ_get: (pointers, at) => list(texts.env, pointers, at),
    clock_time_get(clock, _precision, out) {
      const time = clock === 0 ? Date.now() : performance.now();
      store64(out, Math.round(time * 1e6));
    },
    random_get: (at, length) => void crypto.getRandomValues(bytesAt(at, length)),
    proc_exit(code) {
      throw new Exit(code);
    },

    fd_prestat_get(id, out) {
      if (id !== ROOT) refuse("badDescriptor");
      store32(out, 0);
      store32(out + 4, 1);
    },
    fd_prestat_dir_name: (_id, at) => void bytesAt(at, 1).set([47]),
    fd_fdstat_get(id, out) {
      const { type } = opened(id);
      bytesAt(out, 24).fill(0);
      view().setUint8(out, type);
      bytesAt(out + 8, 16).fill(255);
    },
    fd_filestat_get(id, out) {
      const { type, file } = opened(id);
      describe({ type, size: file?.size ?? 0 }, out);
    },
    fd_read: read,
    fd_pread: (id, at, count, from, out) => read(id, at, count, out, from),
    fd_write: write,
    fd_pwrite: (id, at, count, from, out) => write(id, at, count, out, from),
    fd_sync() {},
    fd_close(id) {
      opened(id).close?.();
      descriptors.delete(id);
    },
    fd_readdir(id, at, length, from, out) {
      const entries = [...files.entries(opened(id).path)].map(([name, type], index) => {
        const text = new TextEncoder().encode(name);
        const entry = new DataView(new ArrayBuffer(24));
        entry.setBigUint64(0, BigInt(index + 1), true);
        entry.setUint32(16, text.length, true);
        entry.setUint8(20, type);
        return joined([new Uint8Array(entry.buffer), text]);
      });
      const bytes = joined(entries.slice(Number(from))).subarray(0, length);
      bytesAt(at, length).set(bytes);
      store32(out, bytes.length);
    },
    path_filestat_get: (_root, _flags, at, length, out) => describe(files.at(pathAt(at, length)), out),
    path_open: (_root, _flags, at, length, how, rights, _inherited, _status, out) =>
      add(files.open(pathAt(at, length), how, rights), out),

    sock_accept: (id, _flags, out) => add(opened(id).accept(), out),
    sock_shutdown: (id) => opened(id).close(),
    poll_oneoff(subscriptions, events, count, out) {
      const asked = Array.from({ length: count }, (_, index) => {
        const at = subscriptions + 48 * index;
        const kind = view().getUint8(at + 8);
        return { at, kind, descriptor: kind === CLOCK ? undefined : opened(view().getUint32(at + 16, true)) };
      });
      const listener = descriptors.get(LISTENER);
      let ready = asked.filter(({ kind, descriptor }) => kind !== CLOCK && descriptor.isReadable !== false);
      if (ready.length === 0) {
        // A server would now wait for its next client.
        if (listener?.isDone) throw new Exit(0);
        ready = asked.filter(({ kind }) => kind === CLOCK);
        // A page's worker can only wait like this.
        const end = performance.now() + Number(view().getBigUint64(ready[0].at + 24, true)) / 1e6;
        while (performance.now() < end);
      }
      for (const [index, { at, kind }] of ready.entries()) {
        const event = events + 32 * index;
        bytesAt(event, 32).fill(0);
        store64(event, view().getBigUint64(at, true));
        view().setUint8(event + 10, kind);
      }
      store32(out, ready.length);
    },
  };
}

/** The calls as a program imports them: each answers an error number. */
const answering = (calls) =>
  Object.fromEntries(
    Object.entries(calls).map(([name, call]) => [
      name,
      (...args) => {
        try {
          call(...args);
          return 0;
        } catch (error) {
          if (error instanceof Refusal) return error.errno;
          throw error;
        }
      },
    ]),
  );

const encoded = (text) => new TextEncoder().encode(text);

/**
 * Runs the command `module` until it ends, or until each client of `requests` has its answer. `files` are bytes by their
 * path below the root. Answers what it printed, its files and the answers of its server, as bytes.
 */
export function runCommand(module, { args = [], files = {}, requests = [], env = {}, readOnly = false }) {
  const stored = new Files(files, readOnly);
  const output = [];
  const terminal = { type: TYPE.terminal, read: () => new Uint8Array(0), write: (bytes) => output.push(bytes) };
  const listener = new Listener(requests);
  const descriptors = new Map([0, 1, 2].map((id) => [id, terminal]));
  descriptors.set(ROOT, { type: TYPE.folder, path: "" });
  if (requests.length > 0) descriptors.set(LISTENER, listener);
  const strings = (list) => list.map((text) => encoded(`${text}\0`));
  const texts = {
    args: strings(["program", ...args]),
    env: strings(Object.entries(env).map(([key, value]) => `${key}=${value}`)),
  };
  const calls = answering(callsOf({ memory: () => instance.exports.memory, files: stored, descriptors, texts }));
  const missing = WebAssembly.Module.imports(module).map(({ name }) => [name, () => ERRNO.noCall]);
  const imports = { wasi_snapshot_preview1: { ...Object.fromEntries(missing), ...calls } };
  const instance = new WebAssembly.Instance(module, imports);
  let code = 0;
  try {
    instance.exports._start();
  } catch (error) {
    if (!(error instanceof Exit)) throw error;
    code = error.code;
  }
  return {
    code,
    output: joined(output),
    files: stored.contents(),
    answers: listener.clients.map(({ answer }) => joined(answer)),
  };
}
