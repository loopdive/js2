// _Z17__cublas_multiplyPfPKfS1_S1_iiiiiiiiiiii
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
p2: i32,
p3: i32,
p4: i32,
p5: i32,
p6: i32,
p7: i32,
p8: i32,
p9: i32,
p10: i32,
p11: i32,
p12: i32,
p13: i32,
p14: i32,
p15: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
var<private> leaving: u32 = 0u;
override group_words: u32 = 1u;
var<workgroup> group_memory: array<u32, group_words>;
var<workgroup> shown: array<f32, 2u * group_threads>;
var<private> round: u32 = 0u;
fn neighbour_xor(by: u32) -> u32 { return thread_index ^ by; }
fn neighbour_down(by: u32, width: u32) -> u32 {
  let behind = (thread_index % 32u) % width + by;
  return select(thread_index, thread_index + by, behind < width);
}
var<workgroup> waiting: atomic<u32>;
fn wait(for_whom: i32) -> i32 {
  if (for_whom != 0i) { atomicOr(&waiting, u32(for_whom)); }
  let found = workgroupUniformLoad(&waiting);
  if (thread_index == 0u) { atomicStore(&waiting, 0u); }
  workgroupBarrier();
  round = round ^ 1u;
  return select(select(1i, 2i, (found & 2u) != 0u), 0i, found == 0u);
}
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: i32;
var s1: i32;
var s2: i32;
var s3: i32;
var s4: i32;
var s5: i32;
var s6: f32;
var s7: f32;
var s8: i32;
var s9: f32;
var s10: f32;
var s11: f32;
var s12: f32;
var s13: i32;
var s14: i32;
var s15: i32;
var s16: i32;
var s17: i32;
var s18: i32;
var s19: i32;
var s20: i32;
var s21: i32;
var s22: i32;
var s23: i32;
var s24: i32;
var s25: i32;
var s26: i32;
var s27: i32;
var s28: i32;
var s29: i32;
var s30: i32;
var s31: i32;
var s32: i32;
var s33: i32;
var s34: i32;
var s35: i32;
var s36: i32;
var s37: i32;
var s38: i32;
var s39: i32;
var s40: i32;
var s41: i32;
var s42: i32;
var s43: i32;
var s44: i32;
var s45: i32;
var s46: f32;
var s47: i32;
var s48: i32;
var s49: i32;
var s50: i32;
var s51: i32;
var s52: i32;
var s53: i32;
var s54: i32;
var s55: i32;
var s56: i32;
var s57: i32;
var s58: i32;
s0 = (0i);
s1 = (2i);
s2 = (1i);
loop {
switch (0i) { default: {
let v20 = s1;
let v22 = (v20 == (2i));
let v23 = s2;
let v25 = (v23 == (1i));
let v26 = (v22 | v25);
if (v26) {
let v27 = s1;
let v29 = (v27 != (0i));
if (v29) {
let v30 = s0;
s3 = v30;
switch (0i) { default: {
switch (0i) { default: {
let v31 = s3;
switch (v31) {
case (1i): {
let v32 = s14;
let v33 = bitcast<f32>(group_memory[(bitcast<u32>(v32)) >> 2u]);
let v34 = s15;
let v35 = bitcast<f32>(group_memory[(bitcast<u32>(v34)) >> 2u]);
let v36 = (v33 * v35);
let v37 = s7;
let v38 = (v37 + v36);
let v39 = s16;
let v40 = bitcast<f32>(group_memory[(bitcast<u32>(v39)) >> 2u]);
let v41 = s17;
let v42 = bitcast<f32>(group_memory[(bitcast<u32>(v41)) >> 2u]);
let v43 = (v40 * v42);
let v44 = (v38 + v43);
let v45 = s18;
let v46 = bitcast<f32>(group_memory[(bitcast<u32>(v45)) >> 2u]);
let v47 = s19;
let v48 = bitcast<f32>(group_memory[(bitcast<u32>(v47)) >> 2u]);
let v49 = (v46 * v48);
let v50 = (v44 + v49);
let v51 = s20;
let v52 = bitcast<f32>(group_memory[(bitcast<u32>(v51)) >> 2u]);
let v53 = s21;
let v54 = bitcast<f32>(group_memory[(bitcast<u32>(v53)) >> 2u]);
let v55 = (v52 * v54);
let v56 = (v50 + v55);
let v57 = s22;
let v58 = bitcast<f32>(group_memory[(bitcast<u32>(v57)) >> 2u]);
let v59 = s23;
let v60 = bitcast<f32>(group_memory[(bitcast<u32>(v59)) >> 2u]);
let v61 = (v58 * v60);
let v62 = (v56 + v61);
let v63 = s24;
let v64 = bitcast<f32>(group_memory[(bitcast<u32>(v63)) >> 2u]);
let v65 = s25;
let v66 = bitcast<f32>(group_memory[(bitcast<u32>(v65)) >> 2u]);
let v67 = (v64 * v66);
let v68 = (v62 + v67);
let v69 = s26;
let v70 = bitcast<f32>(group_memory[(bitcast<u32>(v69)) >> 2u]);
let v71 = s27;
let v72 = bitcast<f32>(group_memory[(bitcast<u32>(v71)) >> 2u]);
let v73 = (v70 * v72);
let v74 = (v68 + v73);
let v75 = s28;
let v76 = bitcast<f32>(group_memory[(bitcast<u32>(v75)) >> 2u]);
let v77 = s29;
let v78 = bitcast<f32>(group_memory[(bitcast<u32>(v77)) >> 2u]);
let v79 = (v76 * v78);
let v80 = (v74 + v79);
let v81 = s30;
let v82 = bitcast<f32>(group_memory[(bitcast<u32>(v81)) >> 2u]);
let v83 = s31;
let v84 = bitcast<f32>(group_memory[(bitcast<u32>(v83)) >> 2u]);
let v85 = (v82 * v84);
let v86 = (v80 + v85);
let v87 = s32;
let v88 = bitcast<f32>(group_memory[(bitcast<u32>(v87)) >> 2u]);
let v89 = s33;
let v90 = bitcast<f32>(group_memory[(bitcast<u32>(v89)) >> 2u]);
let v91 = (v88 * v90);
let v92 = (v86 + v91);
let v93 = s34;
let v94 = bitcast<f32>(group_memory[(bitcast<u32>(v93)) >> 2u]);
let v95 = s35;
let v96 = bitcast<f32>(group_memory[(bitcast<u32>(v95)) >> 2u]);
let v97 = (v94 * v96);
let v98 = (v92 + v97);
let v99 = s36;
let v100 = bitcast<f32>(group_memory[(bitcast<u32>(v99)) >> 2u]);
let v101 = s37;
let v102 = bitcast<f32>(group_memory[(bitcast<u32>(v101)) >> 2u]);
let v103 = (v100 * v102);
let v104 = (v98 + v103);
let v105 = s38;
let v106 = bitcast<f32>(group_memory[(bitcast<u32>(v105)) >> 2u]);
let v107 = s39;
let v108 = bitcast<f32>(group_memory[(bitcast<u32>(v107)) >> 2u]);
let v109 = (v106 * v108);
let v110 = (v104 + v109);
let v111 = s40;
let v112 = bitcast<f32>(group_memory[(bitcast<u32>(v111)) >> 2u]);
let v113 = s41;
let v114 = bitcast<f32>(group_memory[(bitcast<u32>(v113)) >> 2u]);
let v115 = (v112 * v114);
let v116 = (v110 + v115);
let v117 = s42;
let v118 = bitcast<f32>(group_memory[(bitcast<u32>(v117)) >> 2u]);
let v119 = s43;
let v120 = bitcast<f32>(group_memory[(bitcast<u32>(v119)) >> 2u]);
let v121 = (v118 * v120);
let v122 = (v116 + v121);
let v123 = s44;
let v124 = bitcast<f32>(group_memory[(bitcast<u32>(v123)) >> 2u]);
let v125 = s45;
let v126 = bitcast<f32>(group_memory[(bitcast<u32>(v125)) >> 2u]);
let v127 = (v124 * v126);
let v128 = (v122 + v127);
s46 = v128;
s4 = (2i);
s5 = (1i);
leaving = 1u; break;
}
case (2i): {
let v131 = s8;
let v133 = (v131 + (16i));
let v134 = (v133 < arguments.p6);
if (v134) {
let v135 = s46;
s7 = v135;
s8 = v133;
leaving = 2u; break;
} else {
let v136 = s46;
s6 = v136;
leaving = 3u; break;
}
}
case default: {
let v137 = thread.x;
s47 = bitcast<i32>(v137);
let v138 = thread.y;
s48 = bitcast<i32>(v138);
let v139 = (group.x + arguments.first_group_x);
let v141 = (bitcast<i32>(v139) << (bitcast<u32>((4i)) & 31u));
let v142 = (v141 + bitcast<i32>(v138));
s49 = v142;
let v143 = (group.y + arguments.first_group_y);
let v145 = (bitcast<i32>(v143) << (bitcast<u32>((4i)) & 31u));
let v146 = (v145 + bitcast<i32>(v137));
s50 = v146;
let v147 = (group.z + arguments.first_group_z);
let v148 = (bitcast<i32>(v147) * arguments.p11);
let v150 = (v148 * (4i));
let v151 = (arguments.p1 + v150);
let v152 = (v142 * arguments.p9);
let v154 = (v152 * (4i));
let v155 = (v151 + v154);
s51 = v155;
let v156 = (group.z + arguments.first_group_z);
let v157 = (bitcast<i32>(v156) * arguments.p14);
let v159 = (v157 * (4i));
let v160 = (arguments.p2 + v159);
let v161 = (group.y + arguments.first_group_y);
let v163 = (bitcast<i32>(v161) << (bitcast<u32>((4i)) & 31u));
let v164 = (v163 + bitcast<i32>(v138));
let v165 = (v164 * arguments.p13);
let v167 = (v165 * (4i));
let v168 = (v160 + v167);
s52 = v168;
let v170 = (arguments.p6 > (0i));
if (v170) {
let v171 = s49;
let v172 = (v171 < arguments.p4);
s53 = select(0i, 1i, v172);
let v174 = s48;
let v176 = (v174 * (64i));
let v177 = ((0i) + v176);
let v178 = s47;
let v180 = (v178 * (4i));
let v181 = (v177 + v180);
s54 = v181;
let v184 = (v174 * (64i));
let v185 = ((1024i) + v184);
let v187 = (v178 * (4i));
let v188 = (v185 + v187);
s55 = v188;
let v191 = (v174 * (64i));
let v192 = ((0i) + v191);
s14 = v192;
let v195 = (v178 * (64i));
let v196 = ((1024i) + v195);
s15 = v196;
let v199 = (v174 * (64i));
let v200 = ((0i) + v199);
let v202 = (v200 + (4i));
s16 = v202;
let v205 = (v178 * (64i));
let v206 = ((1024i) + v205);
let v208 = (v206 + (4i));
s17 = v208;
let v211 = (v174 * (64i));
let v212 = ((0i) + v211);
let v214 = (v212 + (8i));
s18 = v214;
let v217 = (v178 * (64i));
let v218 = ((1024i) + v217);
let v220 = (v218 + (8i));
s19 = v220;
let v223 = (v174 * (64i));
let v224 = ((0i) + v223);
let v226 = (v224 + (12i));
s20 = v226;
let v229 = (v178 * (64i));
let v230 = ((1024i) + v229);
let v232 = (v230 + (12i));
s21 = v232;
let v235 = (v174 * (64i));
let v236 = ((0i) + v235);
let v238 = (v236 + (16i));
s22 = v238;
let v241 = (v178 * (64i));
let v242 = ((1024i) + v241);
let v244 = (v242 + (16i));
s23 = v244;
let v247 = (v174 * (64i));
let v248 = ((0i) + v247);
let v250 = (v248 + (20i));
s24 = v250;
let v253 = (v178 * (64i));
let v254 = ((1024i) + v253);
let v256 = (v254 + (20i));
s25 = v256;
let v259 = (v174 * (64i));
let v260 = ((0i) + v259);
let v262 = (v260 + (24i));
s26 = v262;
let v265 = (v178 * (64i));
let v266 = ((1024i) + v265);
let v268 = (v266 + (24i));
s27 = v268;
let v271 = (v174 * (64i));
let v272 = ((0i) + v271);
let v274 = (v272 + (28i));
s28 = v274;
let v277 = (v178 * (64i));
let v278 = ((1024i) + v277);
let v280 = (v278 + (28i));
s29 = v280;
let v283 = (v174 * (64i));
let v284 = ((0i) + v283);
let v286 = (v284 + (32i));
s30 = v286;
let v289 = (v178 * (64i));
let v290 = ((1024i) + v289);
let v292 = (v290 + (32i));
s31 = v292;
let v295 = (v174 * (64i));
let v296 = ((0i) + v295);
let v298 = (v296 + (36i));
s32 = v298;
let v301 = (v178 * (64i));
let v302 = ((1024i) + v301);
let v304 = (v302 + (36i));
s33 = v304;
let v307 = (v174 * (64i));
let v308 = ((0i) + v307);
let v310 = (v308 + (40i));
s34 = v310;
let v313 = (v178 * (64i));
let v314 = ((1024i) + v313);
let v316 = (v314 + (40i));
s35 = v316;
let v319 = (v174 * (64i));
let v320 = ((0i) + v319);
let v322 = (v320 + (44i));
s36 = v322;
let v325 = (v178 * (64i));
let v326 = ((1024i) + v325);
let v328 = (v326 + (44i));
s37 = v328;
let v331 = (v174 * (64i));
let v332 = ((0i) + v331);
let v334 = (v332 + (48i));
s38 = v334;
let v337 = (v178 * (64i));
let v338 = ((1024i) + v337);
let v340 = (v338 + (48i));
s39 = v340;
let v343 = (v174 * (64i));
let v344 = ((0i) + v343);
let v346 = (v344 + (52i));
s40 = v346;
let v349 = (v178 * (64i));
let v350 = ((1024i) + v349);
let v352 = (v350 + (52i));
s41 = v352;
let v355 = (v174 * (64i));
let v356 = ((0i) + v355);
let v358 = (v356 + (56i));
s42 = v358;
let v361 = (v178 * (64i));
let v362 = ((1024i) + v361);
let v364 = (v362 + (56i));
s43 = v364;
let v367 = (v174 * (64i));
let v368 = ((0i) + v367);
let v370 = (v368 + (60i));
s44 = v370;
let v373 = (v178 * (64i));
let v374 = ((1024i) + v373);
let v376 = (v374 + (60i));
s45 = v376;
s7 = (0f);
s8 = (0i);
leaving = 2u; break;
} else {
s6 = (0f);
leaving = 3u; break;
}
}
}
if (leaving == 1u) { break; }
if (leaving == 2u) { leaving = 0u; break; }
if (leaving == 3u) { break; }
} }
if (leaving == 1u) { break; }
if (leaving == 3u) { leaving = 0u; break; }
switch (0i) { default: {
let v380 = s8;
let v381 = s47;
let v382 = (v380 + v381);
s56 = v382;
let v383 = (v382 < arguments.p6);
s57 = select(0i, 1i, v383);
let v384 = s53;
let v386 = select((0i), select(0i, 1i, v383), (v384 != 0));
if ((v386 != 0)) {
let v387 = s56;
let v388 = (v387 * arguments.p10);
let v389 = s51;
let v391 = (v388 * (4i));
let v392 = (v389 + v391);
let v393 = bitcast<f32>(memory[(bitcast<u32>(v392)) >> 2u]);
s9 = v393;
break;
} else {
s9 = (0f);
break;
}
} }
switch (0i) { default: {
let v395 = s54;
let v396 = s9;
group_memory[(bitcast<u32>(v395)) >> 2u] = bitcast<u32>(v396);
let v397 = (group.y + arguments.first_group_y);
let v399 = (bitcast<i32>(v397) << (bitcast<u32>((4i)) & 31u));
let v400 = s48;
let v401 = (v399 + v400);
let v402 = (bitcast<u32>(v401) < bitcast<u32>(arguments.p5));
let v403 = s57;
let v405 = select((0i), v403, v402);
if ((v405 != 0)) {
let v406 = s56;
let v407 = (v406 * arguments.p12);
let v408 = s52;
let v410 = (v407 * (4i));
let v411 = (v408 + v410);
let v412 = bitcast<f32>(memory[(bitcast<u32>(v411)) >> 2u]);
s10 = v412;
break;
} else {
s10 = (0f);
break;
}
} }
let v414 = s55;
let v415 = s10;
group_memory[(bitcast<u32>(v414)) >> 2u] = bitcast<u32>(v415);
s4 = (1i);
s5 = (1i);
leaving = 1u; break;
} }
if (leaving == 1u) { leaving = 0u; break; }
switch (0i) { default: {
let v418 = s49;
let v419 = (v418 < arguments.p4);
let v420 = s50;
let v421 = (v420 < arguments.p5);
let v422 = (v419 & v421);
if (v422) {
switch (0i) { default: {
let v424 = (arguments.p3 == (0i));
if (v424) {
let v425 = s6;
s11 = v425;
break;
} else {
let v426 = s49;
let v428 = (v426 * (4i));
let v429 = (arguments.p3 + v428);
let v430 = bitcast<f32>(memory[(bitcast<u32>(v429)) >> 2u]);
let v431 = s6;
let v432 = (v431 + v430);
s11 = v432;
break;
}
} }
switch (0i) { default: {
let v433 = (group.z + arguments.first_group_z);
let v434 = (bitcast<i32>(v433) * arguments.p8);
let v436 = (v434 * (4i));
let v437 = (arguments.p0 + v436);
let v438 = s50;
let v439 = (v438 * arguments.p7);
let v441 = (v439 * (4i));
let v442 = (v437 + v441);
let v443 = s49;
let v445 = (v443 * (4i));
let v446 = (v442 + v445);
s58 = v446;
let v448 = (arguments.p15 == (0i));
if (v448) {
let v449 = s11;
s12 = v449;
break;
} else {
let v450 = s58;
let v451 = bitcast<f32>(memory[(bitcast<u32>(v450)) >> 2u]);
let v452 = s11;
let v453 = (v452 + v451);
s12 = v453;
break;
}
} }
let v454 = s58;
let v455 = s12;
memory[(bitcast<u32>(v454)) >> 2u] = bitcast<u32>(v455);
break;
} else {
break;
}
} }
s4 = (0i);
s5 = (0i);
break;
} else {
let v458 = s0;
s4 = v458;
s5 = v27;
break;
}
} else {
let v459 = s0;
s4 = v459;
s5 = v20;
break;
}
} }
let v460 = s5;
let v461 = wait(v460);
let v463 = (v461 == (0i));
if (v463) {
return;
} else {
let v464 = s4;
s0 = v464;
s1 = v460;
s2 = v461;
continue;
}
}
}

// _Z13scaled_kernelPfPKffi
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
p2: f32,
p3: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: f32;
var s1: i32;
var s2: f32;
var s3: f32;
switch (0i) { default: {
let v4 = (group.x + arguments.first_group_x);
let v5 = group_size_x;
let v6 = (bitcast<i32>(v5) * bitcast<i32>(v4));
let v7 = thread.x;
let v8 = (v6 + bitcast<i32>(v7));
s1 = v8;
let v9 = (v8 < arguments.p3);
if (v9) {
switch (0i) { default: {
let v10 = s1;
let v12 = (v10 * (4i));
let v13 = (arguments.p1 + v12);
let v14 = bitcast<f32>(memory[(bitcast<u32>(v13)) >> 2u]);
s2 = v14;
let v15 = (v14 * arguments.p2);
s3 = v15;
let v17 = (v14 > (0.5f));
if (v17) {
s0 = (1f);
break;
} else {
let v19 = s2;
let v20 = (-v19);
let v21 = exp(v20);
let v22 = (-v21);
s0 = v22;
break;
}
} }
let v23 = s3;
let v24 = s0;
let v25 = (v23 + v24);
let v26 = s1;
let v28 = (v26 * (4i));
let v29 = (arguments.p0 + v28);
memory[(bitcast<u32>(v29)) >> 2u] = bitcast<u32>(v25);
break;
} else {
break;
}
} }
return;
}

// _Z10sum_kernelPfPKf
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
var<private> leaving: u32 = 0u;
override group_words: u32 = 1u;
var<workgroup> group_memory: array<u32, group_words>;
var<workgroup> shown: array<f32, 2u * group_threads>;
var<private> round: u32 = 0u;
fn neighbour_xor(by: u32) -> u32 { return thread_index ^ by; }
fn neighbour_down(by: u32, width: u32) -> u32 {
  let behind = (thread_index % 32u) % width + by;
  return select(thread_index, thread_index + by, behind < width);
}
fn exchange(value: f32, other: u32) -> f32 {
  shown[thread_index] = value;
  workgroupBarrier();
  let found = shown[other];
  workgroupBarrier();
  return found;
}
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: f32;
var s1: i32;
var s2: f32;
var s3: f32;
switch (0i) { default: {
let v2 = (group.x + arguments.first_group_x);
let v3 = group_size_x;
let v4 = (bitcast<i32>(v3) * bitcast<i32>(v2));
let v5 = thread.x;
let v7 = (v4 * (4i));
let v8 = (arguments.p1 + v7);
let v10 = (bitcast<i32>(v5) * (4i));
let v11 = (v8 + v10);
let v12 = bitcast<f32>(memory[(bitcast<u32>(v11)) >> 2u]);
let v15 = exchange(v12, neighbour_down(bitcast<u32>((16i)), bitcast<u32>((32i))));
let v16 = (v12 + v15);
let v19 = exchange(v16, neighbour_down(bitcast<u32>((8i)), bitcast<u32>((32i))));
let v20 = (v16 + v19);
let v23 = exchange(v20, neighbour_down(bitcast<u32>((4i)), bitcast<u32>((32i))));
let v24 = (v20 + v23);
let v27 = exchange(v24, neighbour_down(bitcast<u32>((2i)), bitcast<u32>((32i))));
let v28 = (v24 + v27);
s2 = v28;
let v31 = exchange(v28, neighbour_down(bitcast<u32>((1i)), bitcast<u32>((32i))));
s3 = v31;
let v32 = thread.x;
let v34 = (bitcast<i32>(v32) & (31i));
let v36 = (v34 == (0i));
if (v36) {
let v37 = s2;
let v38 = s3;
let v39 = (v37 + v38);
let v40 = thread.x;
let v42 = (v40 >> (bitcast<u32>((5i)) & 31u));
let v45 = (bitcast<i32>(v42) * (4i));
let v46 = ((0i) + v45);
group_memory[(bitcast<u32>(v46)) >> 2u] = bitcast<u32>(v39);
break;
} else {
break;
}
} }
switch (0i) { default: {
workgroupBarrier();
let v47 = thread.x;
let v49 = (bitcast<i32>(v47) == (0i));
if (v49) {
s0 = (0f);
s1 = (0i);
loop {
let v53 = group_size_x;
let v55 = (v53 >> (bitcast<u32>((5i)) & 31u));
let v56 = s1;
let v57 = (bitcast<u32>(v56) < v55);
if (v57) {
let v59 = s1;
let v61 = (v59 * (4i));
let v62 = ((0i) + v61);
let v63 = bitcast<f32>(group_memory[(bitcast<u32>(v62)) >> 2u]);
let v64 = s0;
let v65 = (v64 + v63);
let v67 = (v59 + (1i));
s0 = v65;
s1 = v67;
continue;
} else {
let v68 = (group.x + arguments.first_group_x);
let v70 = (bitcast<i32>(v68) * (4i));
let v71 = (arguments.p0 + v70);
let v72 = s0;
memory[(bitcast<u32>(v71)) >> 2u] = bitcast<u32>(v72);
leaving = 1u; break;
}
}
if (leaving == 1u) { leaving = 0u; break; }
} else {
break;
}
} }
return;
}

// _Z13uneven_kernelPf
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<u32>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
var<private> leaving: u32 = 0u;
override group_words: u32 = 1u;
var<workgroup> group_memory: array<u32, group_words>;
var<workgroup> shown: array<f32, 2u * group_threads>;
var<private> round: u32 = 0u;
fn neighbour_xor(by: u32) -> u32 { return thread_index ^ by; }
fn neighbour_down(by: u32, width: u32) -> u32 {
  let behind = (thread_index % 32u) % width + by;
  return select(thread_index, thread_index + by, behind < width);
}
var<workgroup> waiting: atomic<u32>;
fn wait(for_whom: i32) -> i32 {
  if (for_whom != 0i) { atomicOr(&waiting, u32(for_whom)); }
  let found = workgroupUniformLoad(&waiting);
  if (thread_index == 0u) { atomicStore(&waiting, 0u); }
  workgroupBarrier();
  round = round ^ 1u;
  return select(select(1i, 2i, (found & 2u) != 0u), 0i, found == 0u);
}
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: i32;
var s1: i32;
var s2: i32;
var s3: i32;
var s4: i32;
var s5: i32;
var s6: f32;
var s7: i32;
var s8: f32;
var s9: i32;
var s10: i32;
var s11: i32;
var s12: f32;
var s13: f32;
var s14: f32;
s0 = (0i);
s1 = (2i);
s2 = (1i);
loop {
switch (0i) { default: {
let v5 = s1;
let v7 = (v5 == (2i));
let v8 = s2;
let v10 = (v8 == (1i));
let v11 = (v7 | v10);
if (v11) {
let v12 = s1;
let v14 = (v12 != (0i));
if (v14) {
let v15 = s0;
s3 = v15;
switch (0i) { default: {
switch (0i) { default: {
let v16 = s3;
switch (v16) {
case (1i): {
let v17 = s10;
let v19 = (v17 % (5i));
s11 = v19;
let v21 = (v19 > (0i));
if (v21) {
let v22 = s10;
let v24 = (v22 % (64i));
let v27 = (v24 * (4i));
let v28 = ((0i) + v27);
let v29 = bitcast<f32>(group_memory[(bitcast<u32>(v28)) >> 2u]);
let v31 = (v29 + (0f));
s12 = v31;
s4 = (2i);
s5 = (1i);
leaving = 1u; break;
} else {
s6 = (0f);
leaving = 2u; break;
}
}
case (2i): {
let v35 = s11;
let v37 = (v35 == (1i));
if (v37) {
let v38 = s12;
s6 = v38;
leaving = 2u; break;
} else {
let v39 = s10;
let v41 = (v39 + (1i));
let v43 = (v41 % (64i));
let v46 = (v43 * (4i));
let v47 = ((0i) + v46);
let v48 = bitcast<f32>(group_memory[(bitcast<u32>(v47)) >> 2u]);
let v49 = s12;
let v50 = (v49 + v48);
s13 = v50;
s4 = (3i);
s5 = (1i);
leaving = 1u; break;
}
}
case (3i): {
let v53 = s11;
let v55 = (v53 == (2i));
if (v55) {
let v56 = s13;
s6 = v56;
leaving = 2u; break;
} else {
let v57 = s13;
let v59 = (v57 + (100f));
let v60 = s11;
let v62 = (v60 == (3i));
if (v62) {
s6 = v59;
leaving = 2u; break;
} else {
s7 = (3i);
s8 = v59;
leaving = 3u; break;
}
}
}
case (4i): {
let v64 = s7;
let v66 = (v64 + (1i));
let v67 = s11;
let v68 = (v66 == v67);
if (v68) {
let v69 = s14;
s6 = v69;
leaving = 2u; break;
} else {
let v70 = s14;
s7 = v66;
s8 = v70;
leaving = 3u; break;
}
}
case default: {
let v71 = thread.x;
s10 = bitcast<i32>(v71);
let v74 = (bitcast<i32>(v71) * (4i));
let v75 = ((0i) + v74);
group_memory[(bitcast<u32>(v75)) >> 2u] = bitcast<u32>((1f));
s4 = (1i);
s5 = (1i);
leaving = 1u; break;
}
}
if (leaving == 1u) { break; }
if (leaving == 2u) { leaving = 0u; break; }
if (leaving == 3u) { break; }
} }
if (leaving == 1u) { break; }
if (leaving == 3u) { leaving = 0u; break; }
let v79 = (group.x + arguments.first_group_x);
let v80 = group_size_x;
let v81 = (bitcast<i32>(v80) * bitcast<i32>(v79));
let v83 = (v81 * (4i));
let v84 = (arguments.p0 + v83);
let v85 = s10;
let v87 = (v85 * (4i));
let v88 = (v84 + v87);
let v89 = s6;
memory[(bitcast<u32>(v88)) >> 2u] = bitcast<u32>(v89);
s4 = (0i);
s5 = (0i);
leaving = 1u; break;
} }
if (leaving == 1u) { leaving = 0u; break; }
let v92 = s7;
let v93 = s10;
let v94 = (v92 + v93);
let v96 = (v94 % (64i));
let v99 = (v96 * (4i));
let v100 = ((0i) + v99);
let v101 = bitcast<f32>(group_memory[(bitcast<u32>(v100)) >> 2u]);
let v102 = s8;
let v103 = (v102 + v101);
s14 = v103;
s4 = (4i);
s5 = (1i);
break;
} else {
let v106 = s0;
s4 = v106;
s5 = v12;
break;
}
} else {
let v107 = s0;
s4 = v107;
s5 = v5;
break;
}
} }
let v108 = s5;
let v109 = wait(v108);
let v111 = (v109 == (0i));
if (v111) {
return;
} else {
let v112 = s4;
s0 = v112;
s1 = v108;
s2 = v109;
continue;
}
}
}

// _Z16histogram_kernelPfPjPKii
struct Arguments {
groups_x: u32,
groups_y: u32,
groups_z: u32,
first_group_x: u32,
first_group_y: u32,
first_group_z: u32,
p0: i32,
p1: i32,
p2: i32,
p3: i32,
}
@group(0) @binding(0) var<storage, read_write> memory: array<atomic<u32>>;
@group(0) @binding(1) var<uniform> arguments: Arguments;
override group_size_x: u32 = 1u;
override group_size_y: u32 = 1u;
override group_size_z: u32 = 1u;
override group_threads: u32 = group_size_x * group_size_y * group_size_z;
var<private> no_bits: u32 = 0u;
var<private> thread_index: u32;
fn atomic_add_float(address: u32, value: f32) -> f32 {
  var old = atomicLoad(&memory[address >> 2u]);
  loop {
    let answer = atomicCompareExchangeWeak(&memory[address >> 2u], old, bitcast<u32>(bitcast<f32>(old) + value));
    if (answer.exchanged) { return bitcast<f32>(old); }
    old = answer.old_value;
  }
}
fn atomic_increment(address: u32, most: u32) -> u32 {
  var old = atomicLoad(&memory[address >> 2u]);
  loop {
    let answer = atomicCompareExchangeWeak(&memory[address >> 2u], old, select(old + 1u, 0u, old >= most));
    if (answer.exchanged) { return old; }
    old = answer.old_value;
  }
}
@compute @workgroup_size(group_size_x, group_size_y, group_size_z)
fn main(@builtin(local_invocation_id) thread: vec3<u32>, @builtin(workgroup_id) group: vec3<u32>,
        @builtin(local_invocation_index) index: u32) {
thread_index = index;
var s0: i32;
switch (0i) { default: {
let v4 = (group.x + arguments.first_group_x);
let v5 = group_size_x;
let v6 = (bitcast<i32>(v5) * bitcast<i32>(v4));
let v7 = thread.x;
let v8 = (v6 + bitcast<i32>(v7));
s0 = v8;
let v9 = (v8 < arguments.p3);
if (v9) {
let v10 = s0;
let v12 = (v10 * (4i));
let v13 = (arguments.p2 + v12);
let v14 = bitcast<i32>(atomicLoad(&memory[(bitcast<u32>(v13)) >> 2u]));
let v16 = (v14 * (4i));
let v17 = (arguments.p0 + v16);
let v18 = f32(v14);
let v20 = (v18 * (0.5f));
let v21 = atomic_add_float(bitcast<u32>(v17), v20);
let v22 = bitcast<i32>(atomicLoad(&memory[(bitcast<u32>(v13)) >> 2u]));
let v24 = (v22 * (4i));
let v25 = (arguments.p1 + v24);
let v27 = atomic_increment(bitcast<u32>(v25), bitcast<u32>((1000i)));
break;
} else {
break;
}
} }
return;
}
