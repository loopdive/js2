;; #8014: exports for countEntries' checks. The comment above an export says what each of its calls does.
(module
  (type $bytes (array i8))
  (data $abc "abc")
  (tag $stop)
  (global $ready (mut i32) (i32.const 0))
  (global $base (mut i32) (i32.const 0))
  (global $cold (mut i32) (i32.const 7))
  (global $calls (mut i32) (i32.const 0))
  (global $turn (mut i32) (i32.const 0))
  (global $warm (mut i32) (i32.const 0))
  (func $setup (global.set $ready (i32.const 1)))
  (func $leaf (result i32) (i32.const 1))
  (func $init (export "init") (global.set $base (i32.const 7)))
  ;; Enters setup on its first call only; returns 8 after init, 1 without it.
  (func $lazy (export "lazy") (result i32)
    (if (i32.eqz (global.get $ready)) (then (call $setup)))
    (i32.add (global.get $base) (call $leaf)))
  ;; Enters setup on its first seven calls: the three warm-ups and measured calls 1 to 4.
  (func $slow (export "slow") (result i32)
    (if (global.get $cold) (then (global.set $cold (i32.sub (global.get $cold) (i32.const 1))) (call $setup)))
    (call $leaf))
  ;; Enters leaf once more than on the call before.
  (func $varying (export "varying") (result i32) (local $i i32)
    (global.set $calls (i32.add (global.get $calls) (i32.const 1)))
    (loop $again
      (drop (call $leaf))
      (br_if $again (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (global.get $calls))))
    (i32.const 0))
  ;; Enters setup and leaf by turns: the same total on every call.
  (func $alternating (export "alternating") (result i32)
    (global.set $turn (i32.eqz (global.get $turn)))
    (if (global.get $turn) (then (call $setup)) (else (drop (call $leaf))))
    (i32.const 0))
  ;; Returns 0 on its first call and 1 after it.
  (func $warming (export "warming") (result i32) (local $was i32)
    (local.set $was (global.get $warm))
    (global.set $warm (call $leaf))
    (local.get $was))
  ;; Returns the third byte of a passive data segment.
  (func $third_byte (export "third_byte") (result i32)
    (drop (call $leaf))
    (array.get_u $bytes (array.new_data $bytes $abc (i32.const 0) (i32.const 3)) (i32.const 2)))
  (func $negative_zero (export "negative_zero") (result f64) (drop (call $leaf)) (f64.const -0))
  (func $wide (export "wide") (result i64) (drop (call $leaf)) (i64.const 8))
  (func $throws (export "throws") (result i32) (drop (call $leaf)) (throw $stop))
  ;; Enters no other function.
  (func $folded (export "folded") (result i32) (i32.const 42)))
