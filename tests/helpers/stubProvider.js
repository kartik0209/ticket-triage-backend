// A provider that returns scripted replies in order. An Error in the list is
// thrown instead of returned. Every request it receives is kept in `requests`.
const stubProvider = (replies) => {
  const requests = [];

  return {
    name: "stub",
    model: "stub-model",
    requests,
    async complete(request) {
      requests.push(request);
      const next = replies[requests.length - 1];

      if (next === undefined) throw new Error("stubProvider: no reply scripted for this call");
      if (next instanceof Error) throw next;

      return { text: next, servedModel: "stub-model-2026", usage: { inputTokens: 100, outputTokens: 20 } };
    },
  };
};

const VALID_REPLY = JSON.stringify({
  category: "billing",
  priority: "high",
  summary: "The customer was charged twice and wants a refund.",
});

module.exports = { stubProvider, VALID_REPLY };
