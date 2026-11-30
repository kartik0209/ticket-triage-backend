const { TransientProviderError, PermanentProviderError } = require("../errors");

// The HTTP part shared by every OpenRouter call (chat completions and Jev
// decisions): sending the request with a timeout, and turning every failure
// into one of our error types, so the worker knows whether to retry or give up.

const DEFAULT_BASE_URL = "https://openrouter.ai/api";

// A bad key, no credits, or an unknown model affects every ticket and needs a
// person to fix it. Tickets wait this long between tries instead of failing at once.
const CONFIG_PROBLEM_RETRY_MS = 5 * 60 * 1000;
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

// Retry-After is either a number of seconds or an HTTP date
const parseRetryAfterMs = (header) => {
  if (!header) return undefined;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_RETRY_AFTER_MS) : undefined;
};

const readJson = async (response) => {
  try {
    return await response.json();
  } catch {
    return null; // e.g. an HTML error page from a proxy
  }
};

// Maps an HTTP error status to the right error type
const errorForStatus = (status, message, retryAfterMs) => {
  const detail = `OpenRouter returned ${status}: ${message}`;

  switch (status) {
    case 401:
    case 402:
    case 404:
      // Bad API key / out of credits / unknown model or no provider supports our request
      return new TransientProviderError(`${detail} (check OPENROUTER_API_KEY, credits and the model ids)`, {
        retryAfterMs: CONFIG_PROBLEM_RETRY_MS,
      });
    case 408:
    case 429:
      return new TransientProviderError(detail, { retryAfterMs });
    default:
      if (status >= 500) return new TransientProviderError(detail, { retryAfterMs });
      // 400 invalid request, 403 blocked by moderation, 413 too large, ...: retrying will not help
      return new PermanentProviderError(detail);
  }
};

/**
 * POSTs JSON to an OpenRouter endpoint (e.g. "/v1/chat/completions") and
 * returns the parsed response body. Throws TransientProviderError or
 * PermanentProviderError on any failure. The API key never appears in errors.
 */
const postToOpenRouter = async ({ path, body, apiKey, timeoutMs, baseUrl = DEFAULT_BASE_URL, fetch = globalThis.fetch }) => {
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-Title": "ticket-triage-backend",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err.name === "TimeoutError" || err.name === "AbortError") {
      throw new TransientProviderError(`OpenRouter did not answer within ${timeoutMs} ms`, { cause: err });
    }
    throw new TransientProviderError(`Could not reach OpenRouter: ${err.message}`, { cause: err });
  }

  const data = await readJson(response);

  if (!response.ok) {
    const message = data?.error?.message || response.statusText || "no details";
    throw errorForStatus(response.status, message, parseRetryAfterMs(response.headers.get("retry-after")));
  }

  // OpenRouter can answer 200 with an error object when the upstream provider fails mid-request
  if (!data || data.error) {
    const code = Number(data?.error?.code) || 502;
    throw errorForStatus(code >= 400 ? code : 502, data?.error?.message || "invalid response body");
  }

  return data;
};

module.exports = { postToOpenRouter, parseRetryAfterMs, DEFAULT_BASE_URL, CONFIG_PROBLEM_RETRY_MS };
