var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function t() {
  let s = 0;
  for (let i = 0; i < 3; i++) {
    {
      class i {}
      s += typeof i === "function" ? 10 : 1;
    }
  }
  return s;
}
log(t());
