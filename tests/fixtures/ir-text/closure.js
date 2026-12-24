// A closure that writes a variable of its function.
function counter() { //| func @counter() -> externref {
  let count = 0;     //|   %0: f64 = const f64 0
                     //|   %1: boxed<f64> = refcell.new %0
  return () => {     //|   %2: closure()->externref = closure.new @counter__closure_0 (%1) captureFieldTypes=[boxed<f64>] signature=closure()->externref
                     //|   %3: callable()->externref = coerce.to_externref %2
                     //|   %4: externref = coerce.to_externref %3
                     //|   %5: string = string.const ""
                     //|   %6: externref = coerce.to_externref %5
                     //|   %7: f64 = const f64 0
                     //|   %8: i32 = const i32 0
                     //|   %9: bool = const bool false
                     //|   call @js.object.init-function (%4, %6, %7, %8, %9)
                     //|   %10: callable()->externref = coerce.to_externref %2
                     //|   %11: externref = coerce.to_externref %10
                     //|   return %11
                     //| }
                     //| func @counter__closure_0(%0: closure()->externref __self) -> externref {
                     //|   %1: boxed<f64> = closure.cap %0 index=0
    count += 1;      //|   %2: f64 = refcell.get %1
                     //|   %3: f64 = const f64 1
                     //|   %4: f64 = binary f64.add %2, %3
                     //|   refcell.set %1, %4
    return count;    //|   %5: f64 = refcell.get %1
                     //|   %6: externref = intrinsic js.number.box (%5)
                     //|   return %6
                     //| }
  };
}
counter()();         //| func @<module-init>() {
                     //|   %0: f64 = const f64 0
                     //|   %1: boxed<f64> = refcell.new %0
                     //|   %2: closure()->externref = closure.new @counter__closure_0 (%1) captureFieldTypes=[boxed<f64>] signature=closure()->externref
                     //|   %3: callable()->externref = coerce.to_externref %2
                     //|   %4: externref = coerce.to_externref %3
                     //|   %5: string = string.const ""
                     //|   %6: externref = coerce.to_externref %5
                     //|   %7: f64 = const f64 0
                     //|   %8: i32 = const i32 0
                     //|   %9: bool = const bool false
                     //|   call @js.object.init-function (%4, %6, %7, %8, %9)
                     //|   %10: callable()->externref = coerce.to_externref %2
                     //|   %11: externref = coerce.to_externref %10
                     //|   %12: externref = intrinsic js.value.undefined ()
                     //|   %13: externref = coerce.to_externref %12
                     //|   %14: externref = coerce.to_externref %11
                     //|   %15: externref = call @js.closure.call:0 (%13, %14)
                     //|   return
                     //| }
