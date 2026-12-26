var out = "";
function log() {
  for (var i = 0; i < arguments.length; i++) out += String(arguments[i]) + " ";
}
function first(tag) {
  return tag.split("-")[0];
}
function L(s) {
  let i = 0;
  for (; i < s.length; i++) {}
  return i;
}
log(L(first("ab_c")) * 100 + L("xyzw"));
