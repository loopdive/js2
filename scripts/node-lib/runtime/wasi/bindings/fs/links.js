// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
// Paths in the WASI grant. Resolve symlinks here when WASI needs a
// physical parent or Node asks for the guest spelling of the target.
const { library } = requireBuiltin;
const { MOST_LINKS, refuse, isDirectory, isLink, textOf, namesIn } = library.internalBinding("fs/nodes");
const { RESULT, loadNode } = library.internalBinding("fs/descriptors");
const { calls, check, locate, storePath, decode, WORDS, BYTES, BYTES_SIZE, loadWord, loadBytes } =
  library.internalBinding("wasi");

// Anchor operation paths before resolving links. A symlink's target is stored verbatim.
// At startup keep relative preopens distinct from absolute ones, including "." versus "/".
function guestPath(path) {
  const text = textOf(path);
  if (!text || text.startsWith("/")) return text;
  if (library.cwd === "/") return text === ".." || text.startsWith("../") ? "/" + text : text;
  return library.cwd + "/" + text;
}

/** What ends with `..` behind a name, or with `.`: only the directory there says what that is. */
const UP_TO_DOTS = /^.*\/\.$|^.*\/\.\.(?=\/|$)/s;
/** `path` without `..` behind a link, which the host would take back in the text before it follows the link. */
function direct(path) {
  const dotted = UP_TO_DOTS.exec(path)?.[0];
  return dotted === undefined ? path : `${follow(dotted)}/${path.slice(dotted.length)}`;
}

/** Calls `call` with where `path` leads. */
function at(path, call, isFollowed = false) {
  const text = direct(guestPath(path));
  const place = locate(isFollowed ? following(text) : text, "");
  check(call(place.directory, place.at, place.length), "");
}
/** The same for two paths. */
function atBoth(path, other, call) {
  const [source, target] = [direct(guestPath(path)), direct(guestPath(other))];
  const from = locate(source, "");
  const to = locate(target, "", from.at + from.length);
  check(call(from.directory, from.at, from.length, to.directory, to.at, to.length), "");
}

function stat(path, isFollowed = true) {
  at(
    path,
    (directory, text, length) => calls.path_filestat_get(directory, isFollowed ? 1 : 0, text, length, WORDS),
    isFollowed,
  );
  return loadNode({ path, isFollowed });
}
function statOrNothing(path, isFollowed) {
  try {
    return stat(path, isFollowed);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

function hostLink(path) {
  let target;
  at(path, (directory, text, length) => {
    const into = text + length;
    const error = calls.path_readlink(directory, text, length, into, BYTES + BYTES_SIZE - into, RESULT);
    if (error === 0) target = decode(loadBytes(into, loadWord(RESULT)));
    return error;
  });
  return target;
}

// A guest absolute path is never a host absolute path. WASI's path_symlink
// takes the host spelling, so store a relative path inside the same grant.
// For readlink preserve the guest spelling while the link is still in place.
const guestLinks = new Map();

function linkLocation(path, creating = false) {
  if (!creating && !guestLinks.size) return;
  const { dirname, basename, join } = requireBuiltin("path");
  const text = textOf(path);
  const base = basename(text);
  const group = guestLinks.get(base);
  if (!creating && !group) return;
  const parent = realpath(dirname(text));
  return { base, parent, name: join(parent, base), group, saved: group?.get(parent) };
}

// Hosts can resolve "../" in a relative target against the spelling of
// the parent alias. Give them the actual directory used to form the link.
// Looking up the components uses lstat and never reenters this function.
function following(path) {
  const location = linkLocation(path);
  if (!location?.saved) return path;
  if (locate(location.name, "").directory !== locate(path, "").directory) refuse("EXDEV");
  return location.name + (path.endsWith("/") ? "/" : "");
}

function symlink(target, path) {
  const guest = textOf(target) || refuse("ENOENT");
  let host = guest;
  let location;
  if (guest.startsWith("/")) {
    location = linkLocation(path, true);
    const resolved = direct(guest);
    const grant = locate(resolved, "").directory;
    if (locate(location.name, "").directory !== grant || locate(guestPath(path), "").directory !== grant)
      refuse("EXDEV");
    host = requireBuiltin("path").relative(location.parent, resolved) || ".";
    if (guest.endsWith("/")) host += "/";
  }
  at(path, (directory, name, length) =>
    calls.path_symlink(name + length, storePath(host, "", name + length), directory, name, length),
  );
  if (location) {
    const { device, number } = stat(path, false);
    const group = location.group ?? new Map();
    group.set(location.parent, { guest, host, device, number });
    guestLinks.set(location.base, group);
  }
}

function readlink(path) {
  const host = hostLink(path);
  const saved = linkLocation(path)?.saved;
  if (!saved || saved.host !== host) return host;
  const { device, number } = stat(path, false);
  return saved.device === device && saved.number === number ? saved.guest : host;
}

/** Where `path` leads, without a link on its way; WASI does not say it. */
function follow(path) {
  let root = path.startsWith("/") ? "/" : "";
  let trail = [];
  let names = namesIn(path);
  let linkCount = 0;
  while (names.length > 0) {
    const [name, ...rest] = names;
    const next = [...trail, name];
    names = rest;
    if (name === "..") {
      // Above the root is the root, and above where the program is only the host can look.
      if (trail.length > 0 && trail.at(-1) !== "..") trail.pop();
      else if (root === "") trail = next;
      continue;
    }
    // Above the directories that the host granted nobody can look.
    const node =
      rest.length > 0 && rest[0] !== ".."
        ? statOrNothing(root + next.join("/"), false)
        : stat(root + next.join("/"), false);
    if (node !== undefined && isLink(node)) {
      if (++linkCount > MOST_LINKS) refuse("ELOOP");
      const target = hostLink(root + next.join("/"));
      if (target.startsWith("/")) [root, trail] = ["/", []];
      names = [...namesIn(target), ...rest];
    } else if (rest[0] === ".." && !isDirectory(node)) refuse("ENOTDIR");
    else trail = next;
  }
  return root + trail.join("/") || ".";
}

function realpath(path) {
  const text = guestPath(path) || refuse("ENOENT");
  const real = follow(text);
  // `a/` and `a/.` are directories only.
  if (/\/\.?$/.test(text)) stat(`${real}/`);
  return real.startsWith("/") ? real : real === "." ? "/" : "/" + real;
}

function unlink(path) {
  const location = linkLocation(path);
  at(path, calls.path_unlink_file);
  if (location?.saved) {
    location.group.delete(location.parent);
    if (!location.group.size) guestLinks.delete(location.base);
  }
}

module.exports = { at, atBoth, stat, statOrNothing, readlink, realpath, symlink, unlink };
