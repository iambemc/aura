// Aura Builder local preview — zero-dependency static server.
// Usage: node serve.mjs [port]   (default 4173)
// Serves ui/index.html at http://localhost:4173 — local demo only,
// mock data, no credentials, no production connection.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const uiFile = join(root, "ui", "index.html");
const port = Number(process.argv[2] || process.env.PORT || 4173);

if (!existsSync(uiFile)) {
  console.error("ERROR: ui/index.html not found next to serve.mjs.");
  console.error("Run from the builder/ directory of branch feature/aura-builder:");
  console.error("  git checkout feature/aura-builder && cd builder && npm run preview");
  process.exit(1);
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`ERROR: invalid port "${process.argv[2]}". Use e.g. node serve.mjs 4173`);
  process.exit(1);
}

const server = createServer(async (req, res) => {
  if (req.url === "/" || req.url === "/index.html") {
    try {
      const html = await readFile(uiFile);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(html);
    } catch (e) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("ERROR reading ui/index.html: " + e.message);
    }
  } else {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found. Aura Builder preview is at /");
  }
});
server.on("error", (e) => {
  if (e.code === "EADDRINUSE") console.error(`ERROR: port ${port} is in use. Try: node serve.mjs ${port + 1}`);
  else console.error("ERROR: " + e.message);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  console.log("Aura Builder local preview (mock data, simulated agents, no production connection)");
  console.log(`Open: http://localhost:${port}`);
  console.log("Stop: Ctrl+C");
});
