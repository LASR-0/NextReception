import { expect, test } from "vitest";
import { MemoryTransport, createEmailChannel } from "./email.js";
import { sampleEmailCommand } from "./sample-email.js";

// The sample-email command (brief 4, leads 1 and 2), through the in-memory
// transport.

const BRANDING = {
  organisationName: "Example Org",
  publicOrigin: "https://reception.example.org",
};
const NOW = new Date("2026-12-10T23:05:00Z");

function run(argv: string[], transport: MemoryTransport | null) {
  const out: string[] = [];
  const err: string[] = [];
  const channel =
    transport === null
      ? null
      : createEmailChannel({
          transport,
          from: { name: "Example Org", address: "reception@example.org" },
          redirectTo: null,
        });
  return sampleEmailCommand(
    argv,
    { channel, branding: BRANDING, now: NOW },
    { out: (line) => out.push(line), err: (line) => err.push(line) },
  ).then((code) => ({ code, out, err }));
}

test("sends one of each email, built as the real ones are, to the address", async () => {
  const transport = new MemoryTransport();
  const { code, out } = await run(
    ["--to", "luke@example.org", "--zone", "Australia/Brisbane"],
    transport,
  );
  expect(code).toBe(0);
  // Visitor text carries invisible zero-width spaces, so it can't be linked.
  const visible = (text: string) => text.replaceAll("\u200b", "");
  expect(transport.sent.map((m) => [m.to, visible(m.subject)])).toEqual([
    [
      "luke@example.org",
      "Sample: Alex Sample (alex.sample@example.com) has arrived at Sample Site",
    ],
    [
      "luke@example.org",
      "Sample: A delivery from Example Freight has arrived at Sample Site",
    ],
    [
      "luke@example.org",
      "Sample: Sam Example is looking after Alex Sample (alex.sample@example.com)",
    ],
  ]);
  expect(out).toHaveLength(3);
  const [visitor, delivery] = transport.sent;
  expect(visitor?.text).toContain("They signed in at 9:05 am AEST.");
  // Buttons with tokens no link has, at NextReception's own address.
  const links = [
    ...(visitor?.text ?? "").matchAll(/\/links\/([A-Za-z0-9_-]{43})/g),
  ];
  expect(links).toHaveLength(4);
  expect(visitor?.text).toContain("https://reception.example.org/links/");
  // What the driver typed is never a link.
  expect(delivery?.html).not.toContain("www.example.com");
  expect(delivery?.html).not.toContain("0400 000 000");
});

test("refuses without an address, or with anything else", async () => {
  for (const argv of [
    [],
    ["--to"],
    ["--to", "not an address"],
    ["--to", "a@example.org", "--zone", "Not/AZone"],
    ["--to", "a@example.org", "--other", "x"],
  ]) {
    const transport = new MemoryTransport();
    const { code, err } = await run(argv, transport);
    expect(code, argv.join(" ")).toBe(2);
    expect(err[0]).toMatch(/^Usage: sample-email/);
    expect(transport.sent).toEqual([]);
  }
});

test("says so when email is off", async () => {
  const { code, err } = await run(["--to", "a@example.org"], null);
  expect(code).toBe(1);
  expect(err[0]).toMatch(/^Email is off/);
});

test("stops at the first email the relay refuses, saying why", async () => {
  const transport = new MemoryTransport();
  transport.failNext(
    1,
    Object.assign(new Error("Invalid login"), {
      code: "EAUTH",
      responseCode: 535,
    }),
  );
  const { code, err } = await run(["--to", "a@example.org"], transport);
  expect(code).toBe(1);
  expect(err.join("\n")).toContain("code: EAUTH");
  expect(err.join("\n")).toContain("relay's answer: 535");
  expect(transport.sent).toEqual([]);
});
