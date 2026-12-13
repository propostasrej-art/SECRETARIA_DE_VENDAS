const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = parseInt(process.env.PORT || "3080", 10);
const API_KEY = process.env.API_KEY || "";
const FORWARD_WEBHOOK_URL = (process.env.FORWARD_WEBHOOK_URL || "").trim();
const FORWARD_API_KEY = (process.env.FORWARD_API_KEY || "").trim();
const DATA_DIR = path.join(__dirname, "recebidos");

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key"
  });
  res.end(JSON.stringify(data, null, 2));
}

function checkAuth(req) {
  if (!API_KEY) return true;
  const headerKey = req.headers["x-api-key"] || "";
  const auth = req.headers["authorization"] || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  return headerKey === API_KEY || bearer === API_KEY;
}

function sanitize(str) {
  return String(str || "item").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
}

function decodeDataUrl(dataUrl) {
  const m = String(dataUrl || "").match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mime: m[1], buffer: Buffer.from(m[2], "base64") };
}

function readBody(req, maxBytes = 100 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error("Payload excede 25 MB"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    return sendJson(res, 204, {});
  }

  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (req.method === "GET" && url.pathname === "/api/health") {
    return sendJson(res, 200, { ok: true, service: "secvendas-rej-api", timestamp: new Date().toISOString() });
  }

  if (!checkAuth(req)) {
    return sendJson(res, 401, { ok: false, error: "Chave API inválida ou ausente." });
  }

  if (req.method === "POST" && url.pathname === "/api/proposta-documentos") {
    try {
      const raw = await readBody(req);
      const payload = JSON.parse(raw || "{}");
      if (!payload.proposta && !payload.ficha) {
        return sendJson(res, 400, { ok: false, error: "Envie 'proposta' ou 'ficha' no corpo JSON." });
      }

      const id = `${Date.now()}_${sanitize(payload.proposta?.unidade || payload.ficha?.unidade || "proposta")}`;
      const itemDir = path.join(DATA_DIR, id);
      const docsDir = path.join(itemDir, "documentos");
      fs.mkdirSync(docsDir, { recursive: true });

      const savedFiles = [];
      const docs = Array.isArray(payload.documentos) ? payload.documentos : [];
      docs.forEach((doc, idx) => {
        const decoded = decodeDataUrl(doc.dataUrl);
        if (decoded) {
          const ext = decoded.mime.includes("pdf") ? ".pdf" : ".jpg";
          const fname = `${idx + 1}_${sanitize(doc.category || "doc")}_${sanitize(doc.name || "arquivo")}`;
          const finalName = fname.toLowerCase().endsWith(ext) ? fname : fname + ext;
          fs.writeFileSync(path.join(docsDir, finalName), decoded.buffer);
          savedFiles.push(finalName);
        }
      });

      const record = {
        id,
        recebidoEm: new Date().toISOString(),
        event: payload.event || "proposta_e_documentos",
        proposta: payload.proposta || null,
        ficha: payload.ficha || null,
        documentosMeta: docs.map((d) => ({
          id: d.id,
          category: d.category,
          name: d.name,
          size: d.size,
          type: d.type
        })),
        savedFiles
      };

      fs.writeFileSync(path.join(itemDir, "proposta.json"), JSON.stringify(record, null, 2), "utf8");

      let forwardResult = null;
      if (!FORWARD_WEBHOOK_URL) {
        console.warn(`[forward] ${id} nao encaminhado: FORWARD_WEBHOOK_URL nao definida`);
      }
      if (FORWARD_WEBHOOK_URL) {
        try {
          const fwdHeaders = { "Content-Type": "application/json" };
          if (FORWARD_API_KEY) {
            fwdHeaders["X-API-Key"] = FORWARD_API_KEY;
            fwdHeaders["Authorization"] = `Bearer ${FORWARD_API_KEY}`;
          }
          const fwdRes = await fetch(FORWARD_WEBHOOK_URL, {
            method: "POST",
            headers: fwdHeaders,
            body: raw
          });
          forwardResult = { ok: fwdRes.ok, status: fwdRes.status };
          if (fwdRes.ok) {
            console.log(`[forward] ${id} -> ${FORWARD_WEBHOOK_URL} status=${fwdRes.status}`);
          } else {
            const bodyText = (await fwdRes.text().catch(() => "")).slice(0, 300);
            console.error(`[forward] ${id} -> ${FORWARD_WEBHOOK_URL} FALHOU status=${fwdRes.status} body=${bodyText}`);
          }
        } catch (fwdErr) {
          forwardResult = { ok: false, error: fwdErr.message };
          console.error(`[forward] ${id} -> ${FORWARD_WEBHOOK_URL} ERRO ${fwdErr.message}`);
        }
      }

      return sendJson(res, 201, {
        ok: true,
        id,
        savedFilesCount: savedFiles.length,
        savedFiles,
        forwarded: forwardResult
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === "GET" && url.pathname === "/api/propostas") {
    try {
      const dirs = fs.readdirSync(DATA_DIR, { withFileTypes: true }).filter((d) => d.isDirectory());
      const list = dirs.map((d) => {
        const p = path.join(DATA_DIR, d.name, "proposta.json");
        if (!fs.existsSync(p)) return null;
        const j = JSON.parse(fs.readFileSync(p, "utf8"));
        return {
          id: j.id,
          recebidoEm: j.recebidoEm,
          unidade: j.proposta?.unidade || j.ficha?.unidade || "",
          titular1: j.proposta?.titular1?.nome || j.ficha?.proponente1?.nome || "",
          valorTotal: j.proposta?.valorTotal || "",
          qtdDocumentos: j.savedFiles?.length || 0
        };
      }).filter(Boolean).sort((a, b) => b.recebidoEm.localeCompare(a.recebidoEm));
      return sendJson(res, 200, { ok: true, total: list.length, propostas: list });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  if (req.method === "GET" && url.pathname.startsWith("/api/propostas/")) {
    const rest = url.pathname.replace("/api/propostas/", "");
    const parts = rest.split("/").filter(Boolean);
    if (parts.length === 3 && parts[1] === "documentos") {
      const id = sanitize(parts[0]);
      const fname = sanitize(decodeURIComponent(parts[2]));
      const filePath = path.join(DATA_DIR, id, "documentos", fname);
      if (!fs.existsSync(filePath)) {
        return sendJson(res, 404, { ok: false, error: "Documento não encontrado." });
      }
      res.writeHead(200, {
        "Content-Type": fname.toLowerCase().endsWith(".pdf") ? "application/pdf" : "application/octet-stream",
        "Content-Disposition": `attachment; filename="${fname}"`,
        "Access-Control-Allow-Origin": "*"
      });
      return fs.createReadStream(filePath).pipe(res);
    }
    const id = sanitize(parts[0] || "");
    const p = path.join(DATA_DIR, id, "proposta.json");
    if (!fs.existsSync(p)) {
      return sendJson(res, 404, { ok: false, error: "Proposta não encontrada." });
    }
    return sendJson(res, 200, JSON.parse(fs.readFileSync(p, "utf8")));
  }

  sendJson(res, 404, { ok: false, error: "Rota não encontrada." });
});

server.listen(PORT, () => {
  console.log(`API Secvendas ReJ rodando em http://localhost:${PORT}`);
});
