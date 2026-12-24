// A closure that writes a variable of its function.
function counter() { //| func @counter() -> externref {
  let count = 0;     //|   %0: f64 = const f64 0
                     //|   %1: boxed<f64> = refcell.new %0
  return () => {     //|   %2: closure()->externref = closure.new @counter__closure_0 (%1) captureFieldTypes=[boxed<f64>] signature=closure()->externref
                     //|   %3: callable()->externref = coerce.to_externref %2
                     //|   %4: externref = coerce.to_externref %3
                     //|   %5: string = string.const ""
                     //|   %6: externref = coerce.to_externref %5
                     //|   %7: i32 = const i32 0
                     //|   %8: bool = const bool false
                     //|   call @js.object.init-function (%4, %6, %0, %7, %8)
                     //|   %9: callable()->externref = coerce.to_externref %2
                     //|   %10: externref = coerce.to_externref %9
                     //|   return %10
                     //| }
                     //| func @counter__closure_0(%0: closure()->externref __self) -> externref {
                     //|   %1: boxed<f64> = closure.cap %0 index=0
    count += 1;      //|   %2: f64 = refcell.get %1
                     //|   %3: f64 = const f64 1
                     //|   %4: f64 = binary f64.add %2, %3
                     //|   refcell.set %1, %4
    return count;    //|   %5: externref = intrinsic js.number.box (%4)
                     //|   return %5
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
                     //|   %7: i32 = const i32 0
                     //|   %8: bool = const bool false
                     //|   call @js.object.init-function (%4, %6, %0, %7, %8)
                     //|   %9: callable()->externref = coerce.to_externref %2
                     //|   %10: externref = coerce.to_externref %9
                     //|   %11: externref = intrinsic js.value.undefined ()
                     //|   %12: externref = coerce.to_externref %11
                     //|   %13: externref = coerce.to_externref %10
                     //|   %14: externref = call @js.closure.call:0 (%12, %13)
                     //|   return
                     //| }
