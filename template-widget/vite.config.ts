import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// While you develop, this stands in for the host's database behind src/store.ts: data/<key> is kept in memory
// until the dev server stops. The factory's test server and the real host provide the same addresses.
function devStore(): Plugin {
  const data = new Map<string, string>();
  return {
    name: "dev-store",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = /^\/data\/([^/?]+)/.exec(req.url ?? "");
        if (!m) return next();
        const send = (code: number, body = "{}") => res.writeHead(code, { "content-type": "application/json" }).end(body);
        if (req.method === "GET") return data.has(m[1]) ? send(200, data.get(m[1])) : send(404);
        if (req.method === "DELETE") return data.delete(m[1]), send(200);
        if (req.method !== "PUT") return send(405);
        let body = "";
        req.on("data", (d) => (body += d));
        req.on("end", () => (data.set(m[1], body), send(200)));
      });
    },
  };
}

export default defineConfig({ plugins: [react(), devStore()] });
