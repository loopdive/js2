// Browser stand-ins for node:fs and the WASI component adapter's node:fs/promises import.
function unavailable(name) {
  throw new Error(name + "() is not available in browser builds");
}
export async function readFile() {
  unavailable("readFile");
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
export function openSync() {
  unavailable("openSync");
}
export function closeSync() {
  unavailable("closeSync");
}
export function renameSync() {
  unavailable("renameSync");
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
  openSync,
  closeSync,
  renameSync,
  rmSync,
};
