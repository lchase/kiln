/** The CSRF token the server put on <body>. Every POST sends it in X-Kiln-CSRF. */
export const csrfToken = () => document.body.dataset.csrf ?? "";

/** POST to a job action. The server answers `{ error }` with a status when the action no longer applies. */
export async function post(path: string, body?: unknown): Promise<void> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "X-Kiln-CSRF": csrfToken(), Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `${path} answered ${res.status}`);
  }
}

/** A refusal from the server: the message it gave and the HTTP status, so a caller can tell a conflict from a bad request. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Send JSON with the CSRF header and read the JSON answer. Throws an `ApiError` with the server's message on a refusal. */
export async function sendJson<T>(method: "POST" | "PUT", path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { "X-Kiln-CSRF": csrfToken(), Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const answer = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(answer.error ?? `${path} answered ${res.status}`, res.status);
  return answer;
}
