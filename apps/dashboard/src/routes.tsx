import { Navigate, type RouteObject } from "react-router";
import { useFrame, isAdmin } from "./frame-context.js";
import { Frame } from "./Frame.js";
import { NotFound } from "./NotFound.js";
import { PeoplePage } from "./PeoplePage.js";
import { YouPage } from "./YouPage.js";

// Every page's address (D106). The frame holds them all; an address with no
// page gets NotFound. The start is People until the Visits page exists
// (brief 5, C1).
export const routes: RouteObject[] = [
  {
    path: "/",
    element: <Frame />,
    children: [
      { index: true, element: <Navigate to="/people" replace /> },
      { path: "people", element: <People /> },
      { path: "you", element: <YouPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];

function People() {
  return <PeoplePage isAdmin={isAdmin(useFrame())} />;
}
