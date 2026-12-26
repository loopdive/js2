var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function run() {
  const p = [1, () => 7];
  return p[1]();
}
log(run());
