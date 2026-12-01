// @ts-check
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

// One config for the whole workspace. Rules that need type information read
// each file's nearest tsconfig.json through the project service.
export default defineConfig([
  globalIgnores([
    "**/dist/",
    "**/build/",
    "**/coverage/",
    "**/generated/",
    "handover/",
    "apps/kiosk-ios/",
  ]),
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      eqeqeq: "error",
      // Output goes through the structured logger, which knows what must
      // never be logged. Scripts opt out file by file.
      "no-console": "error",
    },
  },
  // The dashboard's own code runs in the browser.
  {
    files: ["apps/dashboard/src/**"],
    languageOptions: { globals: globals.browser },
  },
  // Formatting is Prettier's job; turn off every rule that overlaps it.
  prettier,
]);
