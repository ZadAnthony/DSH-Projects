/** Extract a trimmed, non-empty error message from an unknown thrown value. */
export function formatErrorMessage(error: unknown, fallback?: string): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message !== "") return message;
    return fallback ?? "";
  }
  if (typeof error === "string") {
    const message = error.trim();
    if (message !== "") return message;
    return fallback ?? "";
  }
  if (error !== null && typeof error === "object" && "message" in error) {
    const candidate = (error as { readonly message?: unknown }).message;
    if (typeof candidate === "string") {
      const message = candidate.trim();
      if (message !== "") return message;
    }
  }
  if (error === null || error === undefined) {
    return fallback ?? String(error);
  }
  const text = String(error).trim();
  if (text !== "" && text !== "[object Object]") return text;
  return fallback ?? text;
}
