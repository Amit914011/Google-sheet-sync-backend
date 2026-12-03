import { describe, it } from "node:test";
import assert from "node:assert";
import { generateToken, verifyToken, hashToken } from "../services/token.service";

describe("token service", () => {
  it("generates a token and hash pair", () => {
    const { plainToken, tokenHash } = generateToken();

    assert.strictEqual(typeof plainToken, "string");
    assert.ok(plainToken.length > 0);
    assert.strictEqual(typeof tokenHash, "string");
    assert.strictEqual(tokenHash.length, 64);
    assert.notStrictEqual(plainToken, tokenHash);
  });

  it("verifies a valid token against its hash", () => {
    const { plainToken, tokenHash } = generateToken();
    assert.strictEqual(verifyToken(plainToken, tokenHash), true);
  });

  it("rejects an invalid token against its hash", () => {
    const { tokenHash } = generateToken();
    assert.strictEqual(verifyToken("wrong-token", tokenHash), false);
  });

  it("rejects a tampered hash", () => {
    const { plainToken } = generateToken();
    assert.strictEqual(verifyToken(plainToken, "0".repeat(64)), false);
  });

  it("hashes a token deterministically", () => {
    const token = "some-test-token-value";
    const hash1 = hashToken(token);
    const hash2 = hashToken(token);
    assert.strictEqual(hash1, hash2);
    assert.strictEqual(hash1.length, 64);
  });

  it("produces different tokens on each call", () => {
    const a = generateToken();
    const b = generateToken();
    assert.notStrictEqual(a.plainToken, b.plainToken);
    assert.notStrictEqual(a.tokenHash, b.tokenHash);
  });
});