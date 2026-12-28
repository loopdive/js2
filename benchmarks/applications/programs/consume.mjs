// Expose the full output for verification and consume every character during timing.
let output = "";
export function at(i) {
  return output.charCodeAt(i);
}
export function run(i) {
  output = operation(i);
  let hash = 0;
  for (let k = 0; k < output.length; k++) hash = (Math.imul(hash, 31) + output.charCodeAt(k)) | 0;
  return hash;
}
export function size() {
  return output.length;
}
