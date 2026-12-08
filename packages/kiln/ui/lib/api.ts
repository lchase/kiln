/** The CSRF token the server put on <body>. Every POST sends it in X-Kiln-CSRF. */
export const csrfToken = () => document.body.dataset.csrf ?? "";

export async function post(path: string): Promise<void> {
  const res = await fetch(path, { method: "POST", headers: { "X-Kiln-CSRF": csrfToken(), Accept: "application/json" } });
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
}
