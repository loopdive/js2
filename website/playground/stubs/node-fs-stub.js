// Browser stand-ins for node:fs and the WASI component adapter's node:fs/promises import.
export async function readFile() {
  throw new Error("readFile() is not available in browser builds");
}
export function readFileSync() {
  return "";
}
export function writeFileSync() {}
export function existsSync() {
  return false;
}
export function mkdirSync() {}
export function readdirSync() {
  return [];
}
export function statSync() {
  return { isFile: () => false, isDirectory: () => false };
}
export function realpathSync(p) {
  return p;
}
export function mkdtempSync(prefix) {
  return `${prefix}browser-stub`;
}
export function renameSync() {
  throw new Error("renameSync() is not available in browser builds");
}
export function rmSync() {}
export default {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  realpathSync,
  mkdtempSync,
  renameSync,
  rmSync,
};
