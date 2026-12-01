import "@primer/primitives/dist/css/base/size/size.css";
import "@primer/primitives/dist/css/base/typography/typography.css";
import "@primer/primitives/dist/css/functional/size/border.css";
import "@primer/primitives/dist/css/functional/size/size.css";
import "@primer/primitives/dist/css/functional/typography/typography.css";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";
import { BaseStyles } from "@primer/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

// Primer's light and dark themes, picked by the person's system setting
// through the data-color-mode attributes on <html> (index.html).
// Organisation themes (KSB's is the first) come with Site settings later.
createRoot(root).render(
  <StrictMode>
    <BaseStyles>
      <App />
    </BaseStyles>
  </StrictMode>,
);
