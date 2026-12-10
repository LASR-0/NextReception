import type { OutgoingMessage } from "./email.js";

// The one email layout (brief 4, B3): an HTML part that reads well in
// Outlook on the desktop and on phones, and a plain-text part beside it.
// It follows AssetCheckout's techniques, written afresh: one centred table,
// inline styles only, a background colour on every surface as an attribute
// too, light only, and Outlook's VML for the buttons.
//
// It takes plain text only, never HTML, and escapes all of it. Text a
// visitor typed is marked ({ typed }) and also defanged: an invisible break
// after each dot, @ and colon and between long runs of digits, so no mail
// app turns it into a link or a phone number (the architecture's security
// section: the kiosk mustn't become a way to send phishing through the
// organisation's mail). Links come only from the API's own host links, and
// must start with the public origin.

// A piece of a line: our own words, or what a visitor typed.
export type Inline = string | { typed: string };
export type Line = Inline | Inline[];

export interface EmailAction {
  label: string;
  url: string;
}

export type EmailBlock =
  | { kind: "paragraph"; text: Line }
  // Buttons, one under the other; the first is the main one.
  | { kind: "actions"; actions: EmailAction[] }
  // One of several things listed (a reminder's visitors), with its own
  // buttons.
  | { kind: "item"; title: Line; detail?: Line; actions: EmailAction[] };

export interface EmailContent {
  to: string;
  subject: Line;
  heading: Line;
  blocks: EmailBlock[];
}

export interface EmailBranding {
  organisationName: string;
  // Links must start with this (PUBLIC_ORIGIN).
  publicOrigin: string;
}

// Primer's light neutrals and accent (the design system's tokens), so the
// email looks like the dashboard without anything deployment-specific.
const COLOUR = {
  page: "#f6f8fa",
  card: "#ffffff",
  border: "#d1d9e0",
  text: "#1f2328",
  muted: "#59636e",
  accent: "#0969da",
  onAccent: "#ffffff",
  secondary: "#f6f8fa",
};
const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans',Helvetica,Arial,sans-serif";

const ZERO_WIDTH_SPACE = "​";

// Makes visitor text unrecognisable as a link, address or phone number to
// mail apps, while it reads the same.
export function defang(text: string): string {
  return text
    .replace(/[.@:/]/g, (c) => `${c}${ZERO_WIDTH_SPACE}`)
    .replace(/(\d)(?=\d)/g, `$1${ZERO_WIDTH_SPACE}`);
}

// Control characters (line breaks included) become spaces: a line is one
// line, and a subject can't grow a header.
const oneLine = (text: string) => text.replace(/\p{Cc}+/gu, " ");

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const pieces = (line: Line): Inline[] => (Array.isArray(line) ? line : [line]);

// A line as plain text: what the subject and the text part use.
export function plain(line: Line): string {
  return oneLine(
    pieces(line)
      .map((piece) => (typeof piece === "string" ? piece : defang(piece.typed)))
      .join(""),
  );
}

// A line as HTML: escaped, with visitor text defanged.
function html(line: Line): string {
  return escapeHtml(plain(line));
}

function checkedUrl(url: string, origin: string): string {
  if (!url.startsWith(`${origin}/`)) {
    throw new Error("An email link must point at NextReception's own address");
  }
  return url;
}

function button(action: EmailAction, primary: boolean, origin: string): string {
  const url = escapeHtml(checkedUrl(action.url, origin));
  const label = escapeHtml(oneLine(action.label));
  const background = primary ? COLOUR.accent : COLOUR.secondary;
  const colour = primary ? COLOUR.onAccent : COLOUR.text;
  const border = primary ? COLOUR.accent : COLOUR.border;
  // Outlook on Windows draws the VML; everything else the table cell.
  return `<tr><td style="padding:0 0 12px 0;">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${url}" style="height:44px;v-text-anchor:middle;width:280px;" arcsize="14%" strokecolor="${border}" fillcolor="${background}"><w:anchorlock/><center style="color:${colour};font-family:${FONT};font-size:16px;font-weight:600;">${label}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td bgcolor="${background}" style="background:${background};border:1px solid ${border};border-radius:6px;"><a href="${url}" style="display:inline-block;padding:12px 24px;font:600 16px/20px ${FONT};color:${colour};text-decoration:none;border-radius:6px;">${label}</a></td></tr></table><!--<![endif]-->
</td></tr>`;
}

function actionsHtml(actions: EmailAction[], origin: string): string {
  if (actions.length === 0) return "";
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0">${actions
    .map((action, index) => button(action, index === 0, origin))
    .join("")}</table>`;
}

function blockHtml(block: EmailBlock, origin: string): string {
  switch (block.kind) {
    case "paragraph":
      return `<tr><td style="padding:0 32px 16px;font:400 16px/24px ${FONT};color:${COLOUR.text};">${html(block.text)}</td></tr>`;
    case "actions":
      return `<tr><td style="padding:8px 32px 4px;">${actionsHtml(block.actions, origin)}</td></tr>`;
    case "item":
      return `<tr><td style="padding:0 32px 16px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border:1px solid ${COLOUR.border};border-radius:6px;"><tr><td style="padding:16px 16px 4px;font:600 16px/24px ${FONT};color:${COLOUR.text};">${html(block.title)}</td></tr>${
        block.detail === undefined
          ? ""
          : `<tr><td style="padding:0 16px 8px;font:400 14px/20px ${FONT};color:${COLOUR.muted};">${html(block.detail)}</td></tr>`
      }<tr><td style="padding:8px 16px 4px;">${actionsHtml(block.actions, origin)}</td></tr></table></td></tr>`;
  }
}

function actionsText(actions: EmailAction[], origin: string): string[] {
  return actions.map(
    (action) => `${oneLine(action.label)}: ${checkedUrl(action.url, origin)}`,
  );
}

function blockText(block: EmailBlock, origin: string): string {
  switch (block.kind) {
    case "paragraph":
      return plain(block.text);
    case "actions":
      return actionsText(block.actions, origin).join("\n");
    case "item":
      return [
        plain(block.title),
        ...(block.detail === undefined ? [] : [plain(block.detail)]),
        ...actionsText(block.actions, origin),
      ].join("\n");
  }
}

export function footerText(organisationName: string): string {
  return `An automatic message from ${oneLine(organisationName)}'s visitor sign-in. Replies to this email aren't read.`;
}

export function renderEmail(
  content: EmailContent,
  { organisationName, publicOrigin }: EmailBranding,
): OutgoingMessage {
  const subject = plain(content.subject);
  const heading = html(content.heading);
  const organisation = escapeHtml(oneLine(organisationName));
  const footer = escapeHtml(footerText(organisationName));
  const body = content.blocks
    .map((block) => blockHtml(block, publicOrigin))
    .join("\n");

  const htmlPart = `<!DOCTYPE html>
<html lang="en-AU" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<title>${escapeHtml(subject)}</title>
<style>:root{color-scheme:light;supported-color-schemes:light;}a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;}</style>
</head>
<body style="margin:0;padding:0;background:${COLOUR.page};" bgcolor="${COLOUR.page}">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${COLOUR.page}" style="background:${COLOUR.page};">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" bgcolor="${COLOUR.card}" style="width:100%;max-width:600px;background:${COLOUR.card};border:1px solid ${COLOUR.border};border-radius:6px;">
<tr><td style="padding:24px 32px 0;font:600 14px/20px ${FONT};color:${COLOUR.muted};">${organisation}</td></tr>
<tr><td style="padding:8px 32px 16px;"><h1 style="margin:0;font:600 24px/32px ${FONT};color:${COLOUR.text};">${heading}</h1></td></tr>
${body}
<tr><td style="padding:16px 32px 24px;border-top:1px solid ${COLOUR.border};font:400 12px/18px ${FONT};color:${COLOUR.muted};">${footer}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const textPart = [
    plain(content.heading),
    ...content.blocks.map((block) => blockText(block, publicOrigin)),
    "--",
    footerText(organisationName),
  ].join("\n\n");

  return { to: content.to, subject, text: `${textPart}\n`, html: htmlPart };
}
