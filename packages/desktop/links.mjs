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

/** True when `url` is on the same origin as `base`. Parsed, never a string prefix (`http://h:1.evil.com` shares one). */
export function sameOrigin(url, base) {
  try {
    return new URL(url).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

/** Only web links may leave the app for the system browser; `file:`, custom schemes and the rest never do. */
export function isWebUrl(url) {
  try {
    return ["http:", "https:"].includes(new URL(url).protocol);
  } catch {
    return false;
  }
}
