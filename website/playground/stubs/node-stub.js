// Empty stub for Node builtins that are not available in the browser.
// Used by Vite to suppress "externalized for browser compatibility" warnings.
export function createHash() {
  throw new Error("createHash() is not available in browser builds");
}
export function execFileSync() {
  throw new Error("execFileSync() is not available in browser builds");
}
export function spawnSync() {
  throw new Error("spawnSync() is not available in browser builds");
}
export function tmpdir() {
  return "/tmp";
}
export default { createHash, execFileSync, spawnSync, tmpdir };
