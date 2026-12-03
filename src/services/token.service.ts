import crypto from "crypto";

/**
 * Token service for integration credentials.
 *
 * Security notes:
 * - Raw tokens are generated with crypto.randomBytes (sufficient entropy for bearer credentials).
 * - Only the SHA-256 hash of a token is stored in MongoDB.
 * - Raw tokens are never logged, never stored in plaintext, never embedded in URLs/scripts.
 * - Comparison uses crypto.timingSafeEqual to resist timing attacks.
 */

const TOKEN_BYTE_LENGTH = 32; // 256 bits of entropy
const HASH_ALGORITHM = "sha256";

export interface TokenPair {
  /** The raw token, returned to the caller exactly once. */
  plainToken: string;
  /** The hash to persist in the database. */
  tokenHash: string;
}

/**
 * Generate a cryptographically secure random token and its hash.
 */
export const generateToken = (): TokenPair => {
  const plainToken = crypto.randomBytes(TOKEN_BYTE_LENGTH).toString("hex");
  const tokenHash = crypto.createHash(HASH_ALGORITHM).update(plainToken).digest("hex");
  return { plainToken, tokenHash };
};

/**
 * Compare a plaintext token against a stored hash using constant-time comparison.
 */
export const verifyToken = (plainToken: string, tokenHash: string): boolean => {
  const computedHash = crypto.createHash(HASH_ALGORITHM).update(plainToken).digest("hex");

  if (computedHash.length !== tokenHash.length) {
    return false;
  }

  return crypto.timingSafeEqual(Buffer.from(computedHash, "utf8"), Buffer.from(tokenHash, "utf8"));
};

/**
 * Hash a token for storage (used during rotation without exposing the plaintext).
 */
export const hashToken = (plainToken: string): string => {
  return crypto.createHash(HASH_ALGORITHM).update(plainToken).digest("hex");
};