import type { ReactNode } from "react";
import { Navigate, type RouteObject, useLocation } from "react-router";
import { addressForHash } from "./addresses.js";
import { useFrame } from "./frame-context.js";
import { Frame } from "./Frame.js";
import { NotAllowed } from "./NotAllowed.js";
import { NotFound } from "./NotFound.js";
import { PeoplePage } from "./PeoplePage.js";
import { YouPage } from "./YouPage.js";

// Every page's address (D106). The frame holds them all; an address with no
// page gets NotFound, and a page for admins only (D112) opened by anyone
// else gets NotAllowed.
export const routes: RouteObject[] = [
  {
    path: "/",
    element: <Frame />,
    children: [
      { index: true, element: <Start /> },
      {
        path: "people",
        element: (
          <AdminsOnly>
            <PeoplePage isAdmin />
          </AdminsOnly>
        ),
      },
      { path: "you", element: <YouPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];

// The start goes to the first page someone can use: People for admins and
// You for anyone else, until the Visits page (brief 5, C1) is everyone's.
// Brief 1's dashboard lived at the start, its pages at #people and
// #account: a bookmark to one opens its page.
function Start() {
  const { hash } = useLocation();
  const { me } = useFrame();
  return (
    <Navigate
      to={addressForHash(hash) ?? (me.isAdmin ? "/people" : "/you")}
      replace
    />
  );
}

function AdminsOnly({ children }: { children: ReactNode }) {
  return useFrame().me.isAdmin ? children : <NotAllowed />;
}
