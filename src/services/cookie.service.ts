export type CookieEnvironment = {
  trustProxy?: boolean;
  sameSite?: "lax" | "strict" | "none";
  domain?: string;
};

export const isHttpsRequest = (
  req: { secure?: boolean; get(name: string): string | undefined },
  trustProxy = false,
): boolean => req.secure === true || (
  trustProxy
  && req.get("x-forwarded-proto")?.split(",")[0].trim().toLowerCase() === "https"
);

export const authCookieOptions = (
  secure: boolean,
  options: CookieEnvironment,
  maxAge: number,
) => ({
  httpOnly: true,
  secure,
  sameSite: options.sameSite ?? "lax",
  ...(options.domain ? { domain: options.domain } : {}),
  path: "/api/v1",
  maxAge,
});

export const csrfCookieOptions = (
  secure: boolean,
  options: CookieEnvironment,
  maxAge: number,
) => ({
  httpOnly: false,
  secure,
  sameSite: options.sameSite ?? "lax",
  ...(options.domain ? { domain: options.domain } : {}),
  path: "/api/v1",
  maxAge,
});
