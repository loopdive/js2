// The same arithmetic with annotated parameters.
export function hypotenuse(a: number, b: number): number { //| tail-calling func @hypotenuse(%0: f64 a, %1: f64 b) -> f64 {
                                                           //| export func @host$0(%0: f64 host$p0, %1: f64 host$p1) -> f64 {
                                                           //|   %2: f64 = binary f64.mul %0, %0
                                                           //|   %3: f64 = binary f64.mul %1, %1
                                                           //|   %4: f64 = binary f64.add %2, %3
                                                           //|   %5: f64 = intrinsic math.sqrt (%4)
                                                           //|   return %5
                                                           //| }
  return Math.sqrt(a * a + b * b);                         //|   %2: f64 = binary f64.mul %0, %0
                                                           //|   %3: f64 = binary f64.mul %1, %1
                                                           //|   %4: f64 = binary f64.add %2, %3
                                                           //|   %5: f64 = intrinsic math.sqrt (%4)
                                                           //|   return %5
                                                           //| }
}
export const five: number = hypotenuse(3, 4);              //| func @<module-init>() {
                                                           //|   %0: f64 = const f64 5
                                                           //|   global.set @five %0
                                                           //|   %1: i32 = const i32 1
                                                           //|   global.set @five$tdz %1
                                                           //|   return
                                                           //| }
