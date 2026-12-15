import "@primer/primitives/dist/css/base/size/size.css";
import "@primer/primitives/dist/css/base/typography/typography.css";
import "@primer/primitives/dist/css/functional/size/border.css";
import "@primer/primitives/dist/css/functional/size/radius.css";
import "@primer/primitives/dist/css/functional/size/size.css";
import "@primer/primitives/dist/css/functional/typography/typography.css";
import "@primer/primitives/dist/css/functional/themes/light.css";
import "@primer/primitives/dist/css/functional/themes/dark.css";
import { BaseStyles } from "@primer/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { showPickedMode } from "./colour-mode.js";
import { routes } from "./routes.js";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

// Primer's light and dark themes, picked by the person's system setting
// through the data-color-mode attributes on <html> (index.html), or by the
// header's toggle (colour-mode.ts). The organisation's theme, if one is
// set, changes a few of their colours through a stylesheet from the API,
// linked in index.html (D108).
showPickedMode();
createRoot(root).render(
  <StrictMode>
    <BaseStyles>
      <RouterProvider router={createBrowserRouter(routes)} />
    </BaseStyles>
  </StrictMode>,
);
