import { BaseStyles } from "@primer/react";
import { render, screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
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

// Replaces fetch with a fake API that answers each request from
// `answers`: by its method, path and query ("POST /api/visits/5/claim"),
// else by its path and query, else by its path alone; anything else with a
// 404. Returns what was asked for, in order: a GET as its path and query,
// anything else as its method, path and query, and its body if any.
export function fakeApi(answers: Record<string, FakeAnswer>): string[] {
  const asked: string[] = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
      window.location.href,
    );
    const method = init?.method ?? "GET";
    const asking = url.pathname + url.search;
    const body = typeof init?.body === "string" ? ` ${init.body}` : "";
    asked.push(method === "GET" ? asking : `${method} ${asking}${body}`);
    const answer = answers[`${method} ${asking}`] ??
      answers[asking] ??
      answers[url.pathname] ?? { status: 404 };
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

// A menu (MenuSelect) by its label: its button, which is named by the
// label and what's chosen ("Type All types").
export function menuButton(
  label: string,
  within_: HTMLElement = document.body,
): HTMLElement {
  return within(within_).getByRole("button", {
    name: (name) => name === label || name.startsWith(`${label} `),
  });
}

// What a menu shows as chosen.
export const chosenIn = (label: string, within_?: HTMLElement) =>
  menuButton(label, within_).textContent.trim();

// Opens a menu by its label and chooses an option.
export async function choose(
  user: UserEvent,
  label: string,
  option: string,
  within_?: HTMLElement,
) {
  await user.click(menuButton(label, within_));
  await user.click(await screen.findByRole("menuitemradio", { name: option }));
}

// The options a menu offers, opening it and closing it again.
export async function optionsIn(
  user: UserEvent,
  label: string,
  within_?: HTMLElement,
) {
  await user.click(menuButton(label, within_));
  const options = (await screen.findAllByRole("menuitemradio")).map((item) =>
    item.textContent.trim(),
  );
  await user.keyboard("{Escape}");
  return options;
}
