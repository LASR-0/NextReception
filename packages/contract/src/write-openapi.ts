// Writes packages/contract/openapi.json. Run with `pnpm openapi`, which
// builds this package first; this file runs from dist/.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serialiseOpenApiDocument } from "./openapi.js";

const target = fileURLToPath(new URL("../openapi.json", import.meta.url));
writeFileSync(target, serialiseOpenApiDocument());
process.stdout.write(`Wrote ${target}\n`);
