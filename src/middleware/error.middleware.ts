import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

/**
 * Standardized error response shape: { code, message, data }
 */
interface AppError extends Error {
  statusCode?: number;
  status?: number;
  code?: string;
}

/**
 * JSON 404 for unknown routes. Without this Express answers with an HTML page,
 * which the frontend API client cannot parse.
 */
export const notFoundMiddleware = (req: Request, res: Response): void => {
  res.status(404).json({
    code: "NOT_FOUND",
    message: `Route not found: ${req.method} ${req.path}`,
    data: {},
  });
};

/**
 * Centralized error middleware (must be registered last).
 *
 * The full error is logged server-side. Responses for 5xx errors carry a
 * generic message so internal details (database errors, stack traces,
 * connection strings) are never sent to clients.
 */
export const errorMiddleware = (
  err: AppError,
  req: Request,
  res: Response,
  _next: NextFunction
): void => {
  if (err instanceof ZodError) {
    res.status(400).json({
      code: "VALIDATION_ERROR",
      message: "Request validation failed",
      data: {
        issues: err.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    });
    return;
  }

  const statusCode = err.statusCode || err.status || 500;
  const isServerError = statusCode >= 500;
  const code = isServerError ? "INTERNAL_SERVER_ERROR" : err.code || "BAD_REQUEST";

  // Parser errors can retain a request body; never log error objects or row data.
  console.error("Request error:", {
    method: req.method,
    path: req.path,
    statusCode,
    code,
    message: isServerError ? "Internal request failure" : "Client request rejected",
  });

  res.status(statusCode).json({
    code,
    message: isServerError ? "An unexpected server error occurred" : err.message,
    data: {},
  });
};
