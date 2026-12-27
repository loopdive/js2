const PAGES_ORIGIN = "https://js2.loopdive.com";

/**
 * Cloudflare calls this only for paths that are not among the uploaded files:
 * those `assetsignore` leaves out, and those that don't exist, where GitHub
 * Pages answers with its 404 page.
 */
export default {
  fetch(request) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    const { pathname, search } = new URL(request.url);
    return fetch(PAGES_ORIGIN + pathname + search, { method: request.method });
  },
};
