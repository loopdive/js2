// A counted loop over a parameter that no call narrows, with a branch in its body.
function sum(n) {                //| func @sum(%0: f64 n) -> f64 {
  let total = 0;                 //|   %1: f64 = const f64 0
  for (let i = 0; i < n; i++) {  //|   for.loop (%1, %1) loopLabel=0
                                 //|   params {
                                 //|     %2: f64 = loop.param name=total
                                 //|     %3: f64 = loop.param name=i
                                 //|   } cond {
                                 //|     %4: bool = binary f64.lt %3, %0
    if (i % 2 === 0) total += i; //|   } body {
                                 //|     %5: i64 = unary i64.trunc_f64_s %3
                                 //|     %6: i64 = const i64 2n
                                 //|     %7: i64 = binary i64.rem_s %5, %6
                                 //|     %8: i32 = unary i32.wrap_i64 %7
                                 //|     %9: i32 = const i32 0
                                 //|     %10: bool = binary i32.eq %8, %9
                                 //|     %11: f64 = if %10
                                 //|     then {
                                 //|       %12: f64 = binary f64.add %2, %3
                                 //|     } else {
                                 //|       %13: f64 = const f64 1
                                 //|       %14: f64 = binary f64.sub %2, %13
                                 //|     } thenValue=%12 elseValue=%14
                                 //|   } update {  <- line 4
                                 //|     %15: f64 = const f64 1
                                 //|     %16: f64 = binary f64.add %3, %15
                                 //|   } condValue=%4 nexts=(%11, %16)
    else total -= 1;
  }
  return total;                  //|   return %2
                                 //| }
}
sum(10);                         //| func @<module-init>() {
                                 //|   return
                                 //| }
