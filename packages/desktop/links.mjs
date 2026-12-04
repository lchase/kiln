// kiln://jobs/<id> (or kiln://job/<id>) -> board path. Anything else opens the board root.
export function boardPath(link) {
  let url;
  try {
    url = new URL(link);
  } catch {
    return "/";
  }
  if (url.protocol !== "kiln:") return "/";
  const [kind, id] = [url.hostname, url.pathname.replace(/^\/+/, "").split("/")[0]];
  if ((kind === "jobs" || kind === "job") && id) return `/jobs/${encodeURIComponent(decodeURIComponent(id))}`;
  return "/";
}

// `kiln serve` prints its URL once bound; pull it out of the startup banner.
export function serveUrl(output) {
  return /http:\/\/127\.0\.0\.1:\d+/.exec(output)?.[0];
}
