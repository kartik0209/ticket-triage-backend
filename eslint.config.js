import js from "@eslint/js";
import globals from "globals";

export default [
  js.configs.recommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        STATUS_CODES: "readonly",
        STATUS_MESSAGES: "readonly",
        PROCESS_STATUS: "readonly",
        FLOW_TYPE: "readonly",
      },
    },
    rules: {
      semi: ["error", "always"],
      quotes: ["error", "double"],
      "no-unused-vars": ["error", { "argsIgnorePattern": "^_" }],
      "no-control-regex": "off",
    },
  },
];
