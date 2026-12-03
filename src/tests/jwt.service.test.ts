import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createJwtService } from "../services/jwt.service";

const config = {
  secret: "test-jwt-secret-012345678901234567890123456789",
  issuer: "test-issuer",
  audience: "test-audience",
  accessTtlSeconds: 300,
};

describe("JWT access tokens", () => {
  it("signs and verifies a minimal session-bound token", async () => {
    const service = createJwtService(config);
    assert.ok(service);
    const token = await service.signAccessToken({ userId: "user-1", sessionId: "session-1" });
    assert.deepEqual(await service.verifyAccessToken(token), { userId: "user-1", sessionId: "session-1" });
  });

  it("rejects tampering and a different issuer or audience", async () => {
    const service = createJwtService(config);
    const other = createJwtService({ ...config, issuer: "other-issuer" });
    const otherAudience = createJwtService({ ...config, audience: "other-audience" });
    assert.ok(service && other && otherAudience);
    const token = await service.signAccessToken({ userId: "user-1", sessionId: "session-1" });
    assert.equal(await other.verifyAccessToken(token), null);
    assert.equal(await otherAudience.verifyAccessToken(token), null);
    assert.equal(await service.verifyAccessToken(`${token}tampered`), null);
  });

  it("does not create an adapter without complete secure configuration", () => {
    assert.equal(createJwtService(undefined), null);
    assert.equal(createJwtService({ ...config, secret: "too-short" }), null);
    assert.equal(createJwtService({ ...config, issuer: "" }), null);
  });

  it("rejects tokens with missing required session or subject claims", async () => {
    const service = createJwtService(config);
    assert.ok(service);
    const emptyIdentity = await service.signAccessToken({ userId: "", sessionId: "" });
    assert.equal(await service.verifyAccessToken(emptyIdentity), null);
  });

  it("rejects an expired access token", async () => {
    const expired = createJwtService({ ...config, accessTtlSeconds: 1 });
    assert.ok(expired);
    const token = await expired.signAccessToken({ userId: "user-1", sessionId: "session-1" });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.equal(await expired.verifyAccessToken(token), null);
  });
});
