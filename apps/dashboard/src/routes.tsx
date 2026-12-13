import { Navigate, type RouteObject, useLocation } from "react-router";
import { addressForHash } from "./addresses.js";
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
      { index: true, element: <Start /> },
      { path: "people", element: <People /> },
      { path: "you", element: <YouPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];

// The start goes to the first page. Brief 1's dashboard lived at the start,
// its pages at #people and #account: a bookmark to one opens its page.
function Start() {
  const { hash } = useLocation();
  return <Navigate to={addressForHash(hash) ?? "/people"} replace />;
}

function People() {
  return <PeoplePage isAdmin={isAdmin(useFrame())} />;
}
