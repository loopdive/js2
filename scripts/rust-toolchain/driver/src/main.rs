// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//! rustc up to its MIR. In place of LLVM it writes the whole program, monomorphic and with the parts of the standard
//! library it uses, as one JSON file: `js2-rust-mir <out.json> <rustc arguments>`. The format: `packages/frontend-rust/src/mir.ts`.
#![feature(rustc_private)]

extern crate rustc_abi;
extern crate rustc_ast;
extern crate rustc_const_eval;
extern crate rustc_driver;
extern crate rustc_hir;
extern crate rustc_interface;
extern crate rustc_middle;
extern crate rustc_session;
extern crate rustc_span;

mod body;
mod calls;
mod constants;
mod layout;
mod program;

use rustc_driver::{Callbacks, Compilation, run_compiler};
use rustc_interface::interface::Compiler;
use rustc_middle::ty::TyCtxt;

struct WriteProgram {
    out: String,
}

impl Callbacks for WriteProgram {
    fn after_analysis<'tcx>(&mut self, _: &Compiler, tcx: TyCtxt<'tcx>) -> Compilation {
        tcx.dcx().abort_if_errors();
        let program = program::whole_program(tcx);
        std::fs::write(&self.out, program.to_string()).expect("write the program");
        Compilation::Stop
    }
}

fn main() {
    let mut args: Vec<String> = std::env::args().collect();
    assert!(args.len() > 2, "usage: js2-rust-mir <out.json> <rustc arguments>");
    let out = args.remove(1);
    run_compiler(&args, &mut WriteProgram { out });
}
