import "../../components/site-nav.js";
import { load } from "../../public/shared/demo.js";
import { showFigures, showMethod, showProgram, showSolutions } from "./parts.js";

const byId = (id) => document.getElementById(id);

async function main() {
  const index = await (await load("./index.json")).json();
  showMethod(byId("function"), index);
  showFigures(byId("figures"), index, { button: byId("measure"), status: byId("measure-status") });
  showSolutions(byId("solutions"), index);
}

void showProgram(byId("program")).edit();
main().catch((error) => {
  byId("measure-status").textContent = error.message;
});
