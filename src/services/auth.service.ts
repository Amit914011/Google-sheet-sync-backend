import crypto from "crypto";
import bcrypt from "bcrypt";

const BCRYPT_ROUNDS = 12;

export const hashPassword = async (password: string): Promise<string> => bcrypt.hash(password, BCRYPT_ROUNDS);

const verifyLegacyScryptPassword = async (password: string, encoded: string): Promise<boolean> => {
  const [kind, n, r, p, salt, expectedHex] = encoded.split("$");
  if (kind !== "scrypt" || n !== "32768" || r !== "8" || p !== "1" || !salt || !/^[a-f0-9]{128}$/i.test(expectedHex || "")) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const derived = await new Promise<Buffer>((resolve, reject) =>
    crypto.scrypt(password, salt, expected.length, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
  return crypto.timingSafeEqual(derived, expected);
};

export const verifyPassword = async (password: string, encoded: string): Promise<boolean> => {
  if (/^\$2[aby]\$/.test(encoded)) return bcrypt.compare(password, encoded);
  if (encoded.startsWith("scrypt$")) return verifyLegacyScryptPassword(password, encoded);
  return false;
};

export const hashSecret = (value: string): string => crypto.createHash("sha256").update(value).digest("hex");
export const randomSecret = (): string => crypto.randomBytes(32).toString("base64url");
