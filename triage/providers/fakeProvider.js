const { TransientProviderError, PermanentProviderError } = require("../errors");

// A stand-in for a real language model, so the service and its tests run
// without an API key. It classifies by keywords, deterministically, and it can
// simulate every failure the worker must handle. Put a marker in a ticket body:
//
//   [[fake:invalid]]       every reply is unusable (cycles through: not JSON,
//                          a category outside the list, a missing field)
//   [[fake:invalid-once]]  the first reply is unusable, the retry is valid
//   [[fake:timeout]]       the call times out                  (transient)
//   [[fake:rate-limit]]    the provider returns 429, retry in 10s (transient)
//   [[fake:outage]]        the provider returns 503            (transient)
//   [[fake:flaky]]         503 on the first call for this text, then works
//   [[fake:fatal]]         the provider rejects the request     (permanent)
//   [[fake:slow]]          the reply takes 5 seconds

const FAKE_MODEL = "fake-keyword-v1";

// First matching category wins
const CATEGORY_KEYWORDS = [
  ["account", ["log in", "login", "sign in", "password", "locked out", "2fa", "two-factor", "access", "permission", "delete my account", "close my account"]],
  ["billing", ["charge", "refund", "invoice", "payment", "billing", "subscription", "price", "pricing", "receipt", "credit card", "plan"]],
  ["technical", ["error", "bug", "crash", "not working", "broken", "slow", "api", "timeout", "fails", "failing", "outage", "down", "export", "sync"]],
  ["feedback", ["suggest", "feature request", "would be nice", "please add", "love", "great", "feedback", "dark mode"]],
];

const URGENT_KEYWORDS = ["outage", "down for everyone", "all users", "entire team", "whole team", "production", "data loss", "lost all", "security", "breach", "hacked"];
const HIGH_KEYWORDS = ["charged twice", "double charged", "refund", "can't log in", "cannot log in", "locked out", "not working", "broken", "crash"];
const LOW_KEYWORDS = ["suggest", "feature request", "would be nice", "please add", "love", "thanks", "question"];

// Unusable replies, one per kind of validation failure
const INVALID_REPLIES = [
  "Sure! This looks like a billing problem, and I would call it high priority.",
  "{\"category\": \"payments\", \"priority\": \"high\", \"summary\": \"The customer was charged twice.\"}",
  "{\"category\": \"billing\", \"priority\": \"high\"}",
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Whole words only, so "plan" does not match "explain" and "down" does not match "download"
const includesAny = (text, keywords) =>
  keywords.some((keyword) => new RegExp(`\\b${escapeRegExp(keyword)}\\b`).test(text));
// Roughly 4 characters per token: good enough for usage tracking in development
const estimateTokens = (text) => Math.ceil(text.length / 4);

const between = (text, open, close) => {
  const start = text.indexOf(open);
  const end = text.indexOf(close, start + open.length);
  return start === -1 || end === -1 ? "" : text.slice(start + open.length, end).trim();
};

const classify = (subject, body) => {
  const text = `${subject}\n${body}`.toLowerCase();
  const category = (CATEGORY_KEYWORDS.find(([, keywords]) => includesAny(text, keywords)) || ["other"])[0];

  let priority = "medium";
  if (includesAny(text, URGENT_KEYWORDS)) priority = "urgent";
  else if (includesAny(text, HIGH_KEYWORDS)) priority = "high";
  else if (category === "feedback" || includesAny(text, LOW_KEYWORDS)) priority = "low";

  const topic = subject.replace(/\s+/g, " ").slice(0, 150) || "their request";
  return { category, priority, summary: `The customer wrote about: ${topic}.` };
};

const createFakeProvider = ({ latencyMs = 0 } = {}) => {
  // Ticket texts that already failed once, for [[fake:flaky]]
  const flakySeen = new Set();

  return {
    name: "fake",
    model: FAKE_MODEL,

    async complete({ messages }) {
      // Like a real model, the fake only sees the prompt: the ticket is in the first user message
      const prompt = messages.find((message) => message.role === "user")?.content ?? "";
      const subject = between(prompt, "<subject>", "</subject>");
      const body = between(prompt, "<body>", "</body>");
      const attempt = messages.filter((message) => message.role === "assistant").length + 1;
      const has = (marker) => body.includes(`[[fake:${marker}]]`);

      await sleep(has("slow") ? 5000 : latencyMs);

      if (has("timeout")) throw new TransientProviderError("the model did not answer in time (simulated timeout)");
      if (has("rate-limit")) throw new TransientProviderError("rate limited by the provider (simulated 429)", { retryAfterMs: 10_000 });
      if (has("outage")) throw new TransientProviderError("the provider is unavailable (simulated 503)");
      if (has("fatal")) throw new PermanentProviderError("the provider rejected the request (simulated 400)");
      if (has("flaky") && !flakySeen.has(prompt)) {
        flakySeen.add(prompt);
        throw new TransientProviderError("the provider is unavailable (simulated 503, fails once)");
      }

      const unusable = has("invalid") || (has("invalid-once") && attempt === 1);
      const text = unusable
        ? INVALID_REPLIES[(attempt - 1) % INVALID_REPLIES.length]
        : JSON.stringify(classify(subject, body));

      return {
        text,
        servedModel: FAKE_MODEL,
        usage: {
          inputTokens: estimateTokens(messages.map((message) => message.content).join("")),
          outputTokens: estimateTokens(text),
        },
      };
    },
  };
};

module.exports = { createFakeProvider, FAKE_MODEL };
