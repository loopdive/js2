import { load } from "../../shared/demo.js";
import { answerPage } from "../../shared/measure.js";
import { measureBuild } from "./builds.js";

const read = async (file) => (await load(`./builds/${file}`)).arrayBuffer();

answerPage(({ program, build, text }) => measureBuild(program, build, text, read));
