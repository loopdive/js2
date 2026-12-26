import { load } from "../../shared/demo.js";
import { answerPage } from "../../shared/measure.js";
import { measureBuild } from "./builds.js";

const read = async (file) => (await load(`./builds/${file}`)).arrayBuffer();

answerPage(({ build, index }) => measureBuild(build, index, read));
