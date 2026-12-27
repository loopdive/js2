//! Dead code elimination over a module held as columns of 32-bit words: the trial port of
//! `src/ir/passes/dead-code.ts`. No standard library, no allocation, no calls out: the caller owns all memory.
#![cfg_attr(not(feature = "bench"), no_std)]

mod columns;
mod dead_code;
mod scan;

pub use columns::{Column, Function, Module};
pub use dead_code::Status;

/// Drops the dead code of `count` functions from `first` on. Threads may work on different functions of one module at
/// the same time, each with its own scratch. Answers 0 or a negative `Status`.
///
/// `dropped` tells which allocations went. The list of a function stands at the place of its first instruction plus
/// its row: how many, then their numbers.
///
/// # Safety
/// `module` describes columns that nobody else uses in these functions, `scratch` has `scratch_words` words, and
/// `dropped` one word for each instruction and each function of the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn js2_dead_code(
    module: *const Module,
    first: u32,
    count: u32,
    scratch: *mut i32,
    scratch_words: u32,
    dropped: *mut i32,
) -> i32 {
    for row in first..first + count {
        let result =
            unsafe { dead_code::run(&*module, row, Column::new(scratch, scratch_words), dropped) };
        if let Err(status) = result {
            return status as i32;
        }
    }
    0
}

/// How many of `count` instructions have one of the flags in `mask`: a step that only scans, for the question of SIMD.
///
/// # Safety
/// `flags` has `count` words.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn js2_count_flagged(flags: *const i32, count: u32, mask: i32) -> u32 {
    scan::count_flagged(
        unsafe { core::slice::from_raw_parts(flags, count as usize) },
        mask,
    )
}

#[cfg(not(feature = "bench"))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    #[cfg(target_arch = "wasm32")]
    core::arch::wasm32::unreachable();
    #[cfg(not(target_arch = "wasm32"))]
    loop {}
}
