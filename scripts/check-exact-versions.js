/* eslint-disable no-console -- a command-line check: its output is the point */
// Fails if any workspace package.json declares a dependency with a version
// range. pnpm's saveExact covers `pnpm add pkg`, but not `pnpm add pkg@^1`
// or a hand edit, so this check runs in CI.

import { globSync, readFileSync } from "node:fs";

const manifests = globSync([
  "package.json",
  "apps/*/package.json",
  "packages/*/package.json",
]);

const sections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

// An exact semver version (with an optional prerelease), or a link to a
// package in this workspace.
const allowed = /^(\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?|workspace:\*)$/;

/** @type {string[]} */
const problems = [];

for (const file of manifests) {
  /** @type {unknown} */
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  const manifest = /** @type {Record<string, unknown>} */ (parsed);
  for (const section of sections) {
    const deps = manifest[section];
    if (deps === undefined) continue;
    for (const [name, spec] of Object.entries(
      /** @type {Record<string, string>} */ (deps),
    )) {
      if (!allowed.test(spec)) {
        problems.push(`${file}: ${section}.${name} is "${spec}"`);
      }
    }
  }
}

if (problems.length > 0) {
  console.error("Dependencies must use exact versions:");
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(
  `Exact versions only: ${String(manifests.length)} manifests checked.`,
);
