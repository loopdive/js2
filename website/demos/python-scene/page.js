import "../../components/site-nav.js";
import { SceneDemo } from "./scene-demo.js";

const byId = (id) => document.getElementById(id);

const demo = new SceneDemo(byId("scene"), {
  onChoose({ id }) {
    byId("play-python").href = `../../playground/?example=python/3d/${id}.py`;
    byId("play-js").href = `../../playground/?example=js/3d/${id}.js`;
  },
});
void demo.start(location.hash.slice(1));
