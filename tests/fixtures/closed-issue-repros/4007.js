var a = [1];
var out =
  JSON.stringify(Object.getOwnPropertyDescriptor(a, "length")) +
  Object.getOwnPropertyNames(a).join() +
  a.hasOwnProperty("length");
