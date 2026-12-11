import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { MemoryError } from "@cortex/kernel";
import { errorMessage } from "./log";
import type { Logger } from "./log";

interface ZodLikeError {
  name: "ZodError";
  issues: Array<{ path: PropertyKey[]; message: string }>;
}

/** Matched by name so errors from any zod copy in the workspace are recognized. */
export function isZodError(error: unknown): error is ZodLikeError {
  return error instanceof Error && error.name === "ZodError" && Array.isArray((error as Partial<ZodLikeError>).issues);
}

export function describeZodError(error: ZodLikeError): string {
  return error.issues
    .slice(0, 4)
    .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

/** `MemoryError` carries its HTTP status; everything else unexpected is a 500 without details. */
export function createErrorHandler(logger: Logger) {
  return (error: Error, c: Context): Response => {
    if (error instanceof MemoryError)
      return c.json({ error: error.message, code: error.code }, error.status as ContentfulStatusCode);
    if (isZodError(error)) return c.json({ error: `Invalid request: ${describeZodError(error)}`, code: "invalid" }, 400);
    if (error instanceof HTTPException) return error.getResponse();
    logger.error("http.unhandled_error", { path: c.req.path, method: c.req.method, error: errorMessage(error) });
    return c.json({ error: "Internal server error", code: "internal" }, 500);
  };
}
