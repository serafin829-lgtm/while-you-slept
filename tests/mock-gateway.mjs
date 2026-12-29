// Local stand-in for the Sprites connector gateway, used only by tests and local screenshots.
// It speaks the documented URL shape: /v1/gateway/<provider>/<connection_id>/<path>
import http from "node:http";

const MOCK_T0 = Date.now();
export function startMockGateway(port = 0) {
  const state = { reviews: [], calls: [] };
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const m = url.pathname.match(/^\/v1\/gateway\/([^/]+)\/([^/]+)\/(.*)$/);
    state.calls.push(url.pathname);
    const send = (code, data) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
    if (!m) return send(404, { error: "bad gateway path" });
    const [, provider, , path] = m;
    const T0 = MOCK_T0;
    const ago = (h) => new Date(T0 - h * 3600_000).toISOString();
    if (provider === "github") {
      if (path === "user") return send(200, { login: "serafin829-lgtm", public_repos: 10 });
      if (path === "search/issues") {
        const q = url.searchParams.get("q") || "";
        if (q.includes("review-requested")) return send(200, { items: [
          { number: 42, title: "Retry webhook deliveries with jitter", html_url: "https://github.com/acme/orchard-api/pull/42", repository_url: "https://api.github.com/repos/acme/orchard-api", pull_request: {}, user: { login: "mara" }, updated_at: ago(30), created_at: ago(52), draft: false },
        ] });
        if (q.includes("assignee")) return send(200, { items: [
          { number: 39, title: "Document the rate-limit headers", html_url: "https://github.com/acme/orchard-api/issues/39", repository_url: "https://api.github.com/repos/acme/orchard-api", user: { login: "leo" }, updated_at: ago(80), created_at: ago(90) },
        ] });
        return send(200, { items: [] });
      }
      if (path === "user/repos") return send(200, [{ full_name: "serafin829-lgtm/settle", fork: false, archived: false, pushed_at: ago(5), open_issues_count: 2 }]);
      if (path === "repos/serafin829-lgtm/settle/pulls") return send(200, [
        { number: 7, title: "Add receipt export to CSV", html_url: "https://github.com/serafin829-lgtm/settle/pull/7", user: { login: "nora" }, updated_at: ago(6), created_at: ago(8), draft: false },
      ]);
      if (/\/issues\/\d+$/.test(path)) return send(200, { state: "open", pull_request: {} });
      if (/\/reviews/.test(path)) return send(200, state.reviews);
      return send(404, { message: "Not Found" });
    }
    if (provider === "box") {
      if (path.startsWith("2.0/folders/0/items")) return send(200, { entries: [
        { id: "111", type: "file", name: "Studio_lease_renewal.pdf", modified_at: ago(12), size: 217000, modified_by: { name: "Mara" } },
      ] });
      if (path.startsWith("2.0/folders/0")) return send(200, { name: "All Files", item_collection: { total_count: 4 } });
    }
    return send(404, { error: "unknown" });
  });
  return new Promise((resolve) => srv.listen(port, "127.0.0.1", () => resolve({ srv, state, port: srv.address().port })));
}

if (process.argv[1] && process.argv[1].endsWith("mock-gateway.mjs")) {
  const { port } = await startMockGateway(Number(process.env.MOCK_PORT || 9099));
  console.log("mock gateway on", port);
}
