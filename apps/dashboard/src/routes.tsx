import type { ReactNode } from "react";
import { Navigate, type RouteObject, useLocation } from "react-router";
import { addressForHash } from "./addresses.js";
import { useFrame } from "./frame-context.js";
import { DevicesPage } from "./DevicesPage.js";
import { Frame } from "./Frame.js";
import { KioskButtonEditor } from "./KioskButtonEditor.js";
import { KioskButtonsPage } from "./KioskButtonsPage.js";
import { KioskDepartmentsPage } from "./KioskDepartmentsPage.js";
import { KioskHomePage } from "./KioskHomePage.js";
import { KioskSettingsPage } from "./KioskSettingsPage.js";
import { KioskSetupPage } from "./KioskSetupPage.js";
import { KioskTryPage } from "./KioskTryPage.js";
import { NotAllowed } from "./NotAllowed.js";
import { NotFound } from "./NotFound.js";
import { PeoplePage } from "./PeoplePage.js";
import { PersonPanel } from "./PersonPanel.js";
import { SitesPage } from "./SitesPage.js";
import { VisitPanel } from "./VisitPanel.js";
import { VisitsPage } from "./VisitsPage.js";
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
        path: "visits",
        element: <VisitsPage />,
        children: [{ path: ":visitId", element: <VisitPanel /> }],
      },
      {
        path: "kiosk",
        element: (
          <AdminsOnly>
            <KioskSetupPage />
          </AdminsOnly>
        ),
        children: [
          { index: true, element: <KioskHomePage /> },
          { path: "buttons", element: <KioskButtonsPage /> },
          { path: "buttons/:buttonId", element: <KioskButtonEditor /> },
          { path: "departments", element: <KioskDepartmentsPage /> },
          { path: "settings", element: <KioskSettingsPage /> },
          { path: "try", element: <KioskTryPage /> },
        ],
      },
      {
        path: "people",
        element: (
          <AdminsOnly>
            <PeoplePage />
          </AdminsOnly>
        ),
        children: [{ path: ":personId", element: <PersonPanel /> }],
      },
      {
        path: "devices",
        element: (
          <AdminsOnly>
            <DevicesPage />
          </AdminsOnly>
        ),
      },
      {
        path: "sites",
        element: (
          <AdminsOnly>
            <SitesPage />
          </AdminsOnly>
        ),
      },
      { path: "you", element: <YouPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];

// The start is the Visits page, which everyone can use (D112). Brief 1's
// dashboard lived at the start, its pages at #people and #account: a
// bookmark to one opens its page.
function Start() {
  const { hash } = useLocation();
  return <Navigate to={addressForHash(hash) ?? "/visits"} replace />;
}

function AdminsOnly({ children }: { children: ReactNode }) {
  return useFrame().me.isAdmin ? children : <NotAllowed />;
}
