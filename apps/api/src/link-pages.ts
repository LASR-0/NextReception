import { createHash } from "node:crypto";
import { escapeHtml } from "./email-layout.js";

// The small pages host links open (brief 4, D2), served by the API without
// a login, for a phone as much as a desk. Plain text only goes in, and all
// of it is escaped; the page has one form at most, which posts back to the
// same link. Nothing loads from anywhere: the style is inline, allowed by
// its hash, and a photo comes as a data: URL.

export type LinkField =
  | { kind: "time"; name: string; label: string; value: string }
  | {
      kind: "date";
      name: string;
      label: string;
      value: string;
      min: string;
      max: string;
    };

export interface LinkPage {
  // 200 unless said otherwise.
  status?: number;
  title: string;
  // Why the form's last answer was refused, shown above it.
  error?: string;
  paragraphs?: string[];
  // A JPEG, as a data: URL (the claim page's, D89).
  photo?: { dataUrl: string; alt: string };
  form?: { fields?: LinkField[]; submit: string };
}

const STYLE = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; color: #1f2328; background: #f6f8fa; }
main { max-width: 480px; margin: 0 auto; padding: 24px 16px 48px; }
.org { margin: 0 0 16px; font-size: 14px; font-weight: 600; color: #59636e; }
.card { background: #ffffff; border: 1px solid #d1d9e0; border-radius: 12px; padding: 24px; }
h1 { margin: 0 0 12px; font-size: 24px; line-height: 1.25; font-weight: 600; }
p { margin: 0 0 12px; }
.error { color: #d1242f; font-weight: 600; }
img { display: block; max-width: 100%; max-height: 320px; border-radius: 8px; margin: 0 0 16px; }
label { display: block; margin: 0 0 4px; font-weight: 600; }
input { display: block; width: 100%; font: inherit; padding: 8px 12px; margin: 0 0 16px; border: 1px solid #d1d9e0; border-radius: 6px; background: #ffffff; color: inherit; }
button { display: block; width: 100%; font: inherit; font-weight: 600; padding: 12px 16px; margin: 8px 0 0; border: 0; border-radius: 6px; background: #1f883d; color: #ffffff; }
@media (prefers-color-scheme: dark) {
  body { color: #f0f6fc; background: #0d1117; }
  .org { color: #9198a1; }
  .card { background: #151b23; border-color: #3d444d; }
  .error { color: #f85149; }
  input { background: #0d1117; border-color: #3d444d; }
  button { background: #238636; }
}
`;

const STYLE_HASH = createHash("sha256").update(STYLE, "utf8").digest("base64");

// The pages' own policy: their style by its hash, a photo as data:, forms
// back to the API, and nothing else.
export const LINK_PAGE_CSP = [
  "default-src 'none'",
  `style-src 'sha256-${STYLE_HASH}'`,
  "img-src data:",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

function fieldHtml(field: LinkField): string {
  const id = `f-${field.name}`;
  const range =
    field.kind === "date"
      ? ` min="${escapeHtml(field.min)}" max="${escapeHtml(field.max)}"`
      : "";
  return `<label for="${id}">${escapeHtml(field.label)}</label><input id="${id}" name="${escapeHtml(field.name)}" type="${field.kind}" value="${escapeHtml(field.value)}"${range} required>`;
}

export function renderLinkPage(
  page: LinkPage,
  organisationName: string,
): string {
  const error =
    page.error === undefined
      ? ""
      : `<p class="error" role="alert">${escapeHtml(page.error)}</p>`;
  const paragraphs = (page.paragraphs ?? [])
    .map((text) => `<p>${escapeHtml(text)}</p>`)
    .join("");
  const photo =
    page.photo === undefined
      ? ""
      : `<img src="${escapeHtml(page.photo.dataUrl)}" alt="${escapeHtml(page.photo.alt)}">`;
  const form =
    page.form === undefined
      ? ""
      : `<form method="post">${(page.form.fields ?? []).map(fieldHtml).join("")}<button type="submit">${escapeHtml(page.form.submit)}</button></form>`;
  return `<!DOCTYPE html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="format-detection" content="telephone=no, email=no, address=no, date=no">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(page.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<p class="org">${escapeHtml(organisationName)}</p>
<div class="card">
<h1>${escapeHtml(page.title)}</h1>
${error}${photo}${paragraphs}${form}
</div>
</main>
</body>
</html>
`;
}

// The pages for a link that can't be used.
export const UNKNOWN_LINK: LinkPage = {
  status: 404,
  title: "This link doesn't work",
  paragraphs: [
    "Check that you opened the whole link from the email. If it still doesn't work, the visit is in the dashboard.",
  ],
};
export const EXPIRED_LINK: LinkPage = {
  status: 410,
  title: "This link has expired",
  paragraphs: [
    "Links in visitor emails stop working after a while. The visit is in the dashboard.",
  ],
};
export const USED_LINK: LinkPage = {
  status: 410,
  title: "This link has already been used",
  paragraphs: [
    "Each of these links works once. The visit is in the dashboard.",
  ],
};
export const VISIT_ENDED: LinkPage = {
  status: 410,
  title: "This visit has ended",
  paragraphs: ["The visitor has already signed out."],
};
export const NOT_READY: LinkPage = {
  status: 503,
  title: "This link can't be used yet",
  paragraphs: ["Try again later, or use the dashboard."],
};
export const TOO_MANY: LinkPage = {
  status: 429,
  title: "Too many tries",
  paragraphs: ["Wait a minute, then try the link again."],
};
export const WENT_WRONG: LinkPage = {
  status: 500,
  title: "Something went wrong",
  paragraphs: ["Nothing was changed. Try again in a minute."],
};
