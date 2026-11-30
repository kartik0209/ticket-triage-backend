const crypto = require("crypto");

const digest = (value) => crypto.createHash("sha256").update(value).digest();

/**
 * Requires a valid key in the X-API-Key header; otherwise responds 401.
 *
 * Keys are compared in constant time, on their sha256 digests (so the lengths
 * always match), and every configured key is checked without stopping early.
 * Response timing therefore reveals nothing about how close a guess was.
 */
const requireApiKey = (validKeys) => {
  const validDigests = validKeys.map(digest);

  return (req, res, next) => {
    const provided = req.get("X-API-Key");

    if (provided) {
      const providedDigest = digest(provided);
      const isValid = validDigests.reduce(
        (found, validDigest) => crypto.timingSafeEqual(validDigest, providedDigest) || found,
        false
      );
      if (isValid) return next();
    }

    return res.handler.response(
      STATUS_CODES.UNAUTHORIZED,
      "Missing or invalid API key. Send it in the X-API-Key header."
    );
  };
};

module.exports = requireApiKey;
