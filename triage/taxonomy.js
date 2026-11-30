// What each category and priority means. Used by every prompt (the chat
// prompt for GPT-style models and the Jev decision questions), so the models
// are always given the same definitions. Keys and their order must match
// CATEGORIES and PRIORITIES in utils/constants.js (a test checks this).

const CATEGORY_DESCRIPTIONS = Object.freeze({
  billing: "payments, charges, refunds, invoices, subscriptions, plans, pricing",
  technical: "bugs, errors, crashes, slowness, outages, integrations, how a feature works",
  account: "logging in, passwords, two-factor authentication, access, permissions, profile, closing an account",
  feedback: "suggestions, feature requests, praise, complaints about the product that need no fix",
  other: "anything that fits none of the above, including spam",
});

// Lowest first: Jev's score questions rely on this order
const PRIORITY_DESCRIPTIONS = Object.freeze({
  low: "general questions, feedback, feature requests, cosmetic issues",
  medium: "a real problem with a workaround, or a question that needs an answer soon",
  high: "this customer cannot do something important and has no workaround, or was charged incorrectly",
  urgent: "many users or a whole business blocked, an outage, a security problem, or data loss",
});

module.exports = { CATEGORY_DESCRIPTIONS, PRIORITY_DESCRIPTIONS };
