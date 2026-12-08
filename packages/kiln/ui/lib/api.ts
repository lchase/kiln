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
