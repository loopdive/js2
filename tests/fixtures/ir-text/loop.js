// A counted loop over a number, with a branch in its body.
function sum(n) {                //| func @sum(%0: f64 n) -> f64 {
  let total = 0;                 //|   %1: f64 = const f64 0
  for (let i = 0; i < n; i++) {  //|   for.loop (%1, %1) loopLabel=0
                                 //|   params {
                                 //|     %2: f64 = loop.param name=total
                                 //|     %3: f64 = loop.param name=i
                                 //|   } cond {
                                 //|     %4: bool = binary f64.lt %3, %0
    if (i % 2 === 0) total += i; //|   } body {
                                 //|     %5: f64 = const f64 2
                                 //|     %6: i32 = const i32 1
                                 //|     %7: f64 = const f64 -9223372036854776000
                                 //|     %8: i32 = binary f64.ge %3, %7
                                 //|     %9: f64 = const f64 9223372036854776000
                                 //|     %10: i32 = binary f64.lt %3, %9
                                 //|     %11: i32 = binary i32.and %6, %8
                                 //|     %12: i32 = binary i32.and %11, %10
                                 //|     %13: f64 = if %12
                                 //|     then {
                                 //|       %14: i64 = unary i64.trunc_f64_s %3
                                 //|       %15: i64 = const i64 2n
                                 //|       %16: i64 = binary i64.rem_s %14, %15
                                 //|       %17: f64 = unary f64.convert_i64_s %16
                                 //|       %18: f64 = binary f64.copysign %17, %3
                                 //|     } else {
                                 //|       %19: f64 = call @__fmod (%3, %5)
                                 //|     } thenValue=%18 elseValue=%19
                                 //|     %20: bool = binary f64.eq %13, %1
                                 //|     %21: f64 = if %20
                                 //|     then {
                                 //|       %22: f64 = binary f64.add %2, %3
                                 //|     } else {
                                 //|       %23: f64 = const f64 1
                                 //|       %24: f64 = binary f64.sub %2, %23
                                 //|     } thenValue=%22 elseValue=%24
                                 //|   } update {  <- line 4
                                 //|     %25: f64 = const f64 1
                                 //|     %26: f64 = binary f64.add %3, %25
                                 //|   } condValue=%4 nexts=(%21, %26)
    else total -= 1;
  }
  return total;                  //|   return %2
                                 //| }
}
sum(10);                         //| func @<module-init>() {
                                 //|   %0: f64 = const f64 10
                                 //|   %1: f64 = call @sum (%0)
                                 //|   return
                                 //| }
