import { BaseStyles } from "@primer/react";
import { render } from "@testing-library/react";
import { createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { vi } from "vitest";
import { routes } from "../routes.js";

// Helpers for the dashboard's component tests.

// An answer from the fake API: a status and a JSON body.
export interface FakeAnswer {
  status: number;
  body?: unknown;
}

export const ok = (body: unknown): FakeAnswer => ({ status: 200, body });

// Replaces fetch with a fake API that answers each path from `answers`, by
// its path and query if listed so, else by its path alone; anything else
// with a 404. Returns the paths asked for, with their queries, in order.
export function fakeApi(answers: Record<string, FakeAnswer>): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
      window.location.href,
    );
    const asking = url.pathname + url.search;
    asked.push(asking);
    const answer = answers[asking] ?? answers[url.pathname] ?? { status: 404 };
    return Promise.resolve(
      new Response(
        answer.body === undefined ? null : JSON.stringify(answer.body),
        {
          status: answer.status,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
  });
  return asked;
}

// Renders the dashboard as main.tsx does, opened at `address` (a path, with
// any #fragment), through the browser's own history.
export function renderAt(address: string) {
  window.history.replaceState(null, "", address);
  const router = createBrowserRouter(routes);
  const result = render(
    <BaseStyles>
      <RouterProvider router={router} />
    </BaseStyles>,
  );
  return { ...result, router };
}
