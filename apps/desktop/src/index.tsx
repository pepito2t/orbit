import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./theme/styles.css";
import { render } from "solid-js/web";
import { App } from "./app/App";
import { applyTheme } from "./theme/theme";

applyTheme();

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing from index.html");
render(() => <App />, root);
