// A counted loop over a parameter that no call narrows, with a branch in its body.
function sum(n) {                //| func @sum(%0: externref n) -> f64 {
  let total = 0;                 //|   %1: f64 = const f64 0
  for (let i = 0; i < n; i++) {  //|   for.loop (%1, %1) loopLabel=0
                                 //|   params {
                                 //|     %2: f64 = loop.param name=total
                                 //|     %3: f64 = loop.param name=i
                                 //|   } cond {
                                 //|     %4: f64 = intrinsic js.number.unbox (%0)
                                 //|     %5: bool = binary f64.lt %3, %4
    if (i % 2 === 0) total += i; //|   } body {
                                 //|     %6: i64 = unary i64.trunc_f64_s %3
                                 //|     %7: i64 = const i64 2n
                                 //|     %8: i64 = binary i64.rem_s %6, %7
                                 //|     %9: i32 = unary i32.wrap_i64 %8
                                 //|     %10: i32 = const i32 0
                                 //|     %11: bool = binary i32.eq %9, %10
                                 //|     %12: f64 = if %11
                                 //|     then {
                                 //|       %13: f64 = binary f64.add %2, %3
                                 //|     } else {
                                 //|       %14: f64 = const f64 1
                                 //|       %15: f64 = binary f64.sub %2, %14
                                 //|     } thenValue=%13 elseValue=%15
                                 //|   } update {  <- line 4
                                 //|     %16: f64 = const f64 1
                                 //|     %17: f64 = binary f64.add %3, %16
                                 //|   } condValue=%5 nexts=(%12, %17)
    else total -= 1;
  }
  return total;                  //|   return %2
                                 //| }
}
sum(10);                         //| func @<module-init>() {
                                 //|   %0: f64 = const f64 10
                                 //|   %1: externref = intrinsic js.number.box (%0)
                                 //|   %2: f64 = call @sum (%1)
                                 //|   return
                                 //| }
