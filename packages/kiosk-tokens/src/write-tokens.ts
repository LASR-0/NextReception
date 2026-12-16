import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SWIFT_TOKENS_PATH,
  primerCssDir,
  primerVersion,
  swiftTokens,
} from "./tokens.js";

// `pnpm --filter @nextreception/kiosk-tokens generate`: writes the kiosk's
// Swift tokens from @primer/primitives. Commit what it writes; the tests
// fail while the committed file differs.
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const path = join(root, SWIFT_TOKENS_PATH);
mkdirSync(dirname(path), { recursive: true });
writeFileSync(path, swiftTokens(primerCssDir(), primerVersion()));
process.stdout.write(`Wrote ${SWIFT_TOKENS_PATH}\n`);
