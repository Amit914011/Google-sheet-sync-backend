import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { hashPassword, verifyPassword } from "../services/auth.service";

test("new password hashes use bcrypt and verify correctly", async () => {
  const encoded = await hashPassword("unit-test-password");
  assert.match(encoded, /^\$2[aby]\$12\$/);
  assert.equal(await verifyPassword("unit-test-password", encoded), true);
  assert.equal(await verifyPassword("wrong-password", encoded), false);
});

test("legacy scrypt password hashes remain verifiable", async () => {
  const password = "legacy-unit-test-password";
  const salt = "legacy-test-salt";
  const derived = await new Promise<Buffer>((resolve, reject) =>
    crypto.scrypt(password, salt, 64, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)),
  );
  const encoded = `scrypt$32768$8$1$${salt}$${derived.toString("hex")}`;
  assert.equal(await verifyPassword(password, encoded), true);
  assert.equal(await verifyPassword("wrong-password", encoded), false);
  assert.equal(await verifyPassword(password, "unknown$format"), false);
});
