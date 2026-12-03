export type JwtConfig = {
  secret: string;
  issuer: string;
  audience: string;
  accessTtlSeconds: number;
};

export type AccessTokenClaims = {
  userId: string;
  sessionId: string;
};

export type JwtService = {
  signAccessToken(claims: AccessTokenClaims): Promise<string>;
  verifyAccessToken(token: string): Promise<AccessTokenClaims | null>;
};

export const createJwtService = (config?: JwtConfig): JwtService | null => {
  if (!config?.secret || config.secret.length < 32 || !config.issuer.trim() || !config.audience.trim() || !Number.isInteger(config.accessTtlSeconds) || config.accessTtlSeconds < 1) return null;
  const key = new TextEncoder().encode(config.secret);

  return {
    async signAccessToken(claims) {
      const { SignJWT } = await import("jose");
      return new SignJWT({ typ: "access", sid: claims.sessionId })
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setSubject(claims.userId)
        .setIssuer(config.issuer)
        .setAudience(config.audience)
        .setIssuedAt()
        .setExpirationTime(`${config.accessTtlSeconds}s`)
        .sign(key);
    },
    async verifyAccessToken(token) {
      try {
        const { jwtVerify } = await import("jose");
        const result = await jwtVerify(token, key, {
          algorithms: ["HS256"],
          issuer: config.issuer,
          audience: config.audience,
        });
        const sid = result.payload.sid;
        const sub = result.payload.sub;
        return result.payload.typ === "access" && typeof sid === "string" && sid.length > 0 && typeof sub === "string" && sub.length > 0
          ? { userId: sub, sessionId: sid }
          : null;
      } catch {
        return null;
      }
    },
  };
};
