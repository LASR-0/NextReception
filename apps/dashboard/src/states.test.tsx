import { BaseStyles, Button } from "@primer/react";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, test } from "vitest";
import { Empty, Loading, ProblemWith } from "./states.js";

// The states a page shows instead of its content (brief 5, A5).

const show = (node: ReactNode) => render(<BaseStyles>{node}</BaseStyles>);

test("loading says what is loading, for a screen reader", () => {
  show(<Loading what="visits" />);
  expect(screen.getByText("Loading visits")).toBeDefined();
});

test("empty gives its heading, description and the way on", () => {
  show(
    <Empty
      title="No visitors yet today"
      description="Visitors who sign in at the kiosk show here."
      action={<Button>Show yesterday</Button>}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "No visitors yet today" }),
  ).toBeDefined();
  expect(
    screen.getByText("Visitors who sign in at the kiosk show here."),
  ).toBeDefined();
  expect(screen.getByRole("button", { name: "Show yesterday" })).toBeDefined();
});

describe("a problem with an answer", () => {
  test("shows nothing for one that's fine", () => {
    const { container } = show(
      <ProblemWith result={{ state: "ok", data: null }} />,
    );
    expect(container.textContent).toBe("");
  });

  test("says when they're signed out", () => {
    show(<ProblemWith result={{ state: "signed-out" }} />);
    expect(screen.getByText("You're signed out")).toBeDefined();
  });

  test("says when the API is out of reach", () => {
    show(<ProblemWith result={{ state: "unavailable" }} />);
    expect(screen.getByText("We couldn't reach the server")).toBeDefined();
  });

  test("gives a refusal's message, as text", () => {
    show(
      <ProblemWith
        result={{
          state: "refused",
          status: 409,
          code: "conflict",
          message: "<b>Sam Example</b> already claimed this visit.",
          details: [],
        }}
      />,
    );
    expect(screen.getByText("That didn't work")).toBeDefined();
    expect(
      screen.getByText("<b>Sam Example</b> already claimed this visit."),
    ).toBeDefined();
    expect(document.querySelector("b")).toBeNull();
  });
});
