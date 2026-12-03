import { NextFunction, Request, Response } from "express";
import { ZodError, ZodType } from "zod";

/**
 * Express middleware that validates request body, query or params against a
 * Zod schema. Returns a structured 400 error on validation failure.
 *
 * Express 5 defines `req.query` as a getter-only property, so assigning to it
 * throws a TypeError (and produced HTTP 500 on every validated GET route).
 * The parsed value is therefore attached with Object.defineProperty, which
 * works for body, query and params alike.
 */
export const validate =
  (schema: ZodType, source: "body" | "query" | "params" = "body") =>
  (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req[source]);

    if (!result.success) {
      const zodError = result.error as ZodError;
      const issues = zodError.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      }));

      res.status(400).json({
        code: "VALIDATION_ERROR",
        message: "Request validation failed",
        data: { issues },
      });
      return;
    }

    Object.defineProperty(req, source, {
      value: result.data,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    next();
  };
