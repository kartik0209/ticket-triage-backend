const crypto = require("crypto");

// Whitespace and Unicode differences do not change what a ticket says, so they
// should not stop a cache hit. Case is kept: "URGENT" may matter to the model.
const normalize = (text) => text.normalize("NFC").trim().replace(/\s+/g, " ");

/**
 * sha256 of the normalized subject + body. Two tickets with the same text get
 * the same hash, whoever sent them. Used as part of the triage cache key.
 */
const computeContentHash = (subject, body) => {
  // JSON keeps the two fields apart, so "a b" + "c" never collides with "a" + "b c"
  const payload = JSON.stringify([normalize(subject), normalize(body)]);
  return crypto.createHash("sha256").update(payload).digest("hex");
};

module.exports = { computeContentHash };
