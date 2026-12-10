import { httpError } from "./httpError.js";

/**
 * Validates `req.body` against a Zod schema and replaces `req.body` with parsed data.
 */
export function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const path = firstIssue?.path?.length ? `${firstIssue.path.join(".")}: ` : "";
      return next(httpError(400, `${path}${firstIssue?.message || "Invalid request payload"}`));
    }
    req.body = parsed.data;
    return next();
  };
}

/**
 * Validates `req.query` against a Zod schema and stores parsed data on `req.validatedQuery`.
 */
export function validateQuery(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const path = firstIssue?.path?.length ? `${firstIssue.path.join(".")}: ` : "";
      return next(httpError(400, `${path}${firstIssue?.message || "Invalid query parameters"}`));
    }
    req.validatedQuery = parsed.data;
    return next();
  };
}
