const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { parseTriageOutput, TRIAGE_JSON_SCHEMA } = require("../../triage/outputSchema");
const { InvalidOutputError } = require("../../triage/errors");
const { CATEGORIES, PRIORITIES } = require("../../utils/constants");

const reply = (fields) => JSON.stringify({ category: "billing", priority: "high", summary: "Charged twice.", ...fields });

const assertInvalid = (text, reasonPattern) =>
  assert.throws(() => parseTriageOutput(text), (err) => {
    assert.ok(err instanceof InvalidOutputError, `expected InvalidOutputError, got ${err.name}`);
    assert.match(err.message, reasonPattern);
    return true;
  });

describe("parseTriageOutput: accepts valid replies", () => {
  it("returns exactly category, priority and summary", () => {
    assert.deepEqual(parseTriageOutput(reply()), { category: "billing", priority: "high", summary: "Charged twice." });
  });

  it("accepts JSON wrapped in a ```json code fence", () => {
    assert.equal(parseTriageOutput("```json\n" + reply() + "\n```").category, "billing");
  });

  it("normalizes case and surrounding spaces in category and priority", () => {
    const result = parseTriageOutput(reply({ category: " Billing ", priority: "HIGH" }));
    assert.equal(result.category, "billing");
    assert.equal(result.priority, "high");
  });

  it("trims the summary", () => {
    assert.equal(parseTriageOutput(reply({ summary: "  Charged twice.  " })).summary, "Charged twice.");
  });

  it("drops extra keys instead of storing them", () => {
    const result = parseTriageOutput(reply({ reasoning: "because the customer said so" }));
    assert.deepEqual(Object.keys(result).sort(), ["category", "priority", "summary"]);
  });
});

describe("parseTriageOutput: rejects unusable replies", () => {
  it("empty reply", () => assertInvalid("   ", /empty/));
  it("non-string reply", () => assertInvalid(undefined, /empty/));
  it("plain text instead of JSON", () => assertInvalid("This is a billing issue, high priority.", /not valid JSON/));
  it("truncated JSON", () => assertInvalid("{\"category\": \"billing\", \"prio", /not valid JSON/));
  it("a JSON array", () => assertInvalid("[]", /JSON object/));
  it("a JSON string", () => assertInvalid("\"billing\"", /JSON object/));
  it("missing summary", () => assertInvalid(JSON.stringify({ category: "billing", priority: "high" }), /summary is missing/));
  it("category outside the list", () => assertInvalid(reply({ category: "payments" }), /category must be one of/));
  it("priority outside the list", () => assertInvalid(reply({ priority: "critical" }), /priority must be one of/));
  it("category of the wrong type", () => assertInvalid(reply({ category: 3 }), /category is missing or not a string/));
  it("empty summary", () => assertInvalid(reply({ summary: "   " }), /summary must not be empty/));
  it("multi-line summary", () => assertInvalid(reply({ summary: "Line one.\nLine two." }), /single line/));
  it("summary over 500 characters", () => assertInvalid(reply({ summary: "a".repeat(501) }), /at most 500/));
  it("reports every problem at once", () => assertInvalid(reply({ category: "x", priority: "y" }), /category.*priority/));
});

describe("TRIAGE_JSON_SCHEMA", () => {
  it("uses the same allowed values as the rest of the app", () => {
    assert.deepEqual(TRIAGE_JSON_SCHEMA.properties.category.enum, [...CATEGORIES]);
    assert.deepEqual(TRIAGE_JSON_SCHEMA.properties.priority.enum, [...PRIORITIES]);
    assert.deepEqual(TRIAGE_JSON_SCHEMA.required, ["category", "priority", "summary"]);
    assert.equal(TRIAGE_JSON_SCHEMA.additionalProperties, false);
  });
});
