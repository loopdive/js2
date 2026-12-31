// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// `tsc` as a program of its own: what TypeScript asks of its system, answered with Node's API.
// The two that ask the system for nothing come first, so that js2 can run them while compiling.
import { combinePaths, executeCommandLine, matchFiles, noop, startSystem } from "./compiler.js";
import { LIBRARY_DIRECTORY } from "./libraries.js";
import * as fs from "node:fs";
import * as os from "node:os";
import { resolve } from "node:path";

const statOf = (path) => fs.statSync(path, { throwIfNoEntry: false });
const isKind = (path, kind) => {
  try {
    return statOf(path)?.[kind]() ?? false;
  } catch {
    return false;
  }
};
const directoryExists = (path) => isKind(path, "isDirectory");

function readFile(path) {
  let bytes;
  try {
    bytes = fs.readFileSync(path);
  } catch {
    return undefined;
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    for (let i = 0; i + 1 < bytes.length; i += 2) [bytes[i], bytes[i + 1]] = [bytes[i + 1], bytes[i]];
    return bytes.toString("utf16le", 2, bytes.length & ~1);
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString("utf16le", 2);
  const hasMark = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return bytes.toString("utf8", hasMark ? 3 : 0);
}

function entriesOf(path) {
  const [files, directories] = [[], []];
  try {
    for (const entry of fs.readdirSync(path || ".", { withFileTypes: true })) {
      const kind = entry.isSymbolicLink() ? statOf(combinePaths(path, entry.name)) : entry;
      if (kind?.isFile()) files.push(entry.name);
      else if (kind?.isDirectory()) directories.push(entry.name);
    }
  } catch {
    return { files: [], directories: [] };
  }
  return { files: files.sort(), directories: directories.sort() };
}

function realpath(path) {
  try {
    return fs.realpathSync(resolve(directory, path));
  } catch {
    return path;
  }
}

// js2 programs are in `/` for `process.cwd()`, and a shell tells where it started them.
const directory = process.env.PWD || process.cwd();
const isCaseSensitive = process.platform !== "win32" && process.platform !== "darwin";
const system = {
  args: process.argv.slice(2),
  newLine: os.EOL,
  useCaseSensitiveFileNames: isCaseSensitive,
  write: (text) => void process.stdout.write(text),
  getWidthOfTerminal: () => process.stdout.columns,
  writeOutputIsTTY: () => process.stdout.isTTY,
  readFile,
  writeFile: (path, data, withMark) => fs.writeFileSync(path, withMark ? "\uFEFF" + data : data),
  resolvePath: (path) => resolve(directory, path),
  fileExists: (path) => isKind(path, "isFile"),
  directoryExists,
  createDirectory(path) {
    if (!directoryExists(path)) fs.mkdirSync(path);
  },
  getExecutingFilePath: () => LIBRARY_DIRECTORY + "/tsc.js",
  getCurrentDirectory: () => directory,
  getDirectories: (path) => entriesOf(path).directories,
  getEnvironmentVariable: (name) => process.env[name] || "",
  readDirectory: (path, extensions, excludes, includes, depth) =>
    matchFiles(path, extensions, excludes, includes, isCaseSensitive, directory, depth, entriesOf, realpath),
  getModifiedTime: (path) => statOf(path)?.mtime,
  setModifiedTime: (path, time) => fs.utimesSync(path, time, time),
  deleteFile: (path) => fs.rmSync(path, { force: true }),
  getFileSize: (path) => (isKind(path, "isFile") ? statOf(path).size : 0),
  exit: (code) => process.exit(code),
  realpath,
};
startSystem(system);
executeCommandLine(system, noop, system.args);
