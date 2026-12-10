import { describe, expect, test } from "vitest";
import {
  type EmailContent,
  defang,
  escapeHtml,
  plain,
  renderEmail,
} from "./email-layout.js";
import { MemoryTransport, createEmailChannel } from "./email.js";

// The email layout and its escaping (brief 4, B3). Every name, place and
// address is invented.

const BRANDING = {
  organisationName: "Example Org",
  publicOrigin: "https://reception.example.org",
};
const LINK = "https://reception.example.org/links/abc123";
const ZWSP = "​";

const content = (visitor: string): EmailContent => ({
  to: "sam.example@example.org",
  subject: [{ typed: visitor }, " has arrived at Example North"],
  heading: [{ typed: visitor }, " has arrived"],
  blocks: [
    { kind: "paragraph", text: [{ typed: visitor }, " is at Example North."] },
    {
      kind: "actions",
      actions: [
        { label: "Claim", url: LINK },
        { label: "I'm away", url: `${LINK}-away` },
      ],
    },
  ],
});

// Every link in the HTML part.
const hrefs = (html: string) =>
  [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

describe("the email layout", () => {
  test("gives the subject, heading, words, buttons and footer in both parts", () => {
    const email = renderEmail(content("Alex Sample"), BRANDING);
    expect(email.to).toBe("sam.example@example.org");
    expect(email.subject).toBe("Alex Sample has arrived at Example North");
    expect(email.html).toContain("Alex Sample has arrived</h1>");
    expect(email.html).toContain("Example Org</td>");
    expect(email.html).toContain(">Claim</a>");
    expect(email.html).toContain(
      "An automatic message from Example Org&#39;s visitor sign-in. Replies to this email aren&#39;t read.",
    );
    expect(email.text).toBe(
      [
        "Alex Sample has arrived",
        "Alex Sample is at Example North.",
        `Claim: ${LINK}\nI'm away: ${LINK}-away`,
        "--",
        "An automatic message from Example Org's visitor sign-in. Replies to this email aren't read.",
      ].join("\n\n") + "\n",
    );
  });

  test("links only to NextReception's own links, for Outlook (VML) and everyone else", () => {
    const { html } = renderEmail(content("Alex Sample"), BRANDING);
    expect(new Set(hrefs(html))).toEqual(new Set([LINK, `${LINK}-away`]));
    expect(html).toContain(
      '<v:roundrect xmlns:v="urn:schemas-microsoft-com:vml"',
    );
  });

  test("refuses a link anywhere else", () => {
    for (const url of [
      "https://evil.example.org/links/abc",
      "https://reception.example.org.evil.example/x",
      "javascript:alert(1)",
    ]) {
      expect(() =>
        renderEmail(
          {
            ...content("Alex"),
            blocks: [{ kind: "actions", actions: [{ label: "Go", url }] }],
          },
          BRANDING,
        ),
      ).toThrow("An email link must point at NextReception's own address");
    }
  });

  test.each([
    ["HTML", '<script>alert(1)</script><a href="https://evil.example">x</a>'],
    ["a URL", "www.evil.example/login"],
    ["a full URL", "https://evil.example/reset?u=1"],
    ["an email address", "it-support@evil.example"],
    ["a phone number", "0412 345 678 or 0412345678"],
  ])(
    "keeps a visitor's name holding %s as plain text: escaped, not linked, in subject and body",
    (_case, visitor) => {
      const email = renderEmail(content(visitor), BRANDING);
      // Nothing becomes markup or a link: only our two buttons.
      expect(new Set(hrefs(email.html))).toEqual(
        new Set([LINK, `${LINK}-away`]),
      );
      expect(email.html).not.toContain("<script");
      expect(email.html).not.toContain("evil.example");
      for (const run of ["0412", "345", "678"]) {
        expect(email.html).not.toContain(run);
      }
      for (const part of [email.subject, email.text]) {
        for (const unbroken of [
          "evil.example",
          "www.evil",
          "@evil",
          "https://evil",
          "0412",
          "345",
        ]) {
          expect(part).not.toContain(unbroken);
        }
      }
      // Yet it reads the same once the invisible breaks are taken out.
      expect(email.subject.replaceAll(ZWSP, "")).toBe(
        `${visitor} has arrived at Example North`,
      );
    },
  );

  test("leaves our own words as they are", () => {
    expect(plain(["Example North, 2 Example St.", { typed: "x" }])).toBe(
      "Example North, 2 Example St.x",
    );
  });

  test("makes a line break in any text a space, so a subject is one line", () => {
    const email = renderEmail(
      content("Alex\r\nBcc: everyone@example.org"),
      BRANDING,
    );
    expect(email.subject).not.toMatch(/[\r\n]/);
    expect(email.subject.startsWith("Alex Bcc")).toBe(true);
  });

  test("lists items with their own detail and buttons", () => {
    const email = renderEmail(
      {
        to: "sam.example@example.org",
        subject: "Visitors still signed in",
        heading: "Visitors still signed in",
        blocks: [
          {
            kind: "item",
            title: [{ typed: "Alex Sample" }],
            detail: "Signed in at 9:05 am",
            actions: [{ label: "Sign out", url: LINK }],
          },
        ],
      },
      BRANDING,
    );
    expect(email.html).toContain("Signed in at 9:05 am");
    expect(email.text).toContain(
      `Alex Sample\nSigned in at 9:05 am\nSign out: ${LINK}`,
    );
  });

  test("goes through the email channel as one multipart message, with nothing a visitor typed made into markup", async () => {
    const transport = new MemoryTransport();
    await createEmailChannel({
      transport,
      from: { name: "Example Org", address: "reception@example.org" },
      redirectTo: null,
    }).send(renderEmail(content("<b>Alex</b>"), BRANDING));
    const raw = transport.sent[0]?.raw ?? "";
    expect(raw).toContain("multipart/alternative");
    expect(raw).not.toContain("<b>Alex</b>");
  });
});

describe("escapeHtml and defang", () => {
  test("escape every character HTML treats specially", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );
  });

  test("break up links, addresses and numbers invisibly", () => {
    expect(defang("a.b@c:d/e 123")).toBe(
      `a.${ZWSP}b@${ZWSP}c:${ZWSP}d/${ZWSP}e 1${ZWSP}2${ZWSP}3`,
    );
    expect(defang("Alex O'Brien-Sample")).toBe("Alex O'Brien-Sample");
  });
});
