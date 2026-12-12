const express = require("express");
const router = express.Router();
const { noCache } = require("../utils/http");
const { isAgentOnline, listAgents, forwardToAgent } = require("../utils/relay");

function allowCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "*");
}

function rawBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

// GET /api/relay/agents — which panels are currently connected
router.get("/api/relay/agents", (req, res) => {
  noCache(res);
  allowCors(res);
  res.json({ status: true, agents: listAgents() });
});

// ANY /relay/:agentId/...  — forwarded straight to that panel
router.all(/^\/relay\/[^/]+(\/.*)?$/, async (req, res) => {
  noCache(res);
  allowCors(res);

  if (req.method === "OPTIONS") return res.status(204).end();

  const match = req.originalUrl.match(/^\/relay\/([^/?]+)(\/[^?]*)?(\?.*)?$/);
  if (!match) {
    return res.status(400).json({ status: false, message: "bad relay path" });
  }

  const agentId = decodeURIComponent(match[1]);
  const forwardPath = (match[2] || "/") + (match[3] || "");

  if (!isAgentOnline(agentId)) {
    return res.status(503).json({ status: false, message: `agent "${agentId}" is offline` });
  }

  try {
    const body = await rawBody(req);

    const resp = await forwardToAgent(agentId, {
      method: req.method,
      path: forwardPath,
      headers: req.headers,
      body
    });

    res.status(resp.status || 200);
    if (resp.headers) {
      for (const [key, value] of Object.entries(resp.headers)) {
        if (!["content-length", "transfer-encoding", "connection"].includes(key.toLowerCase())) {
          res.set(key, value);
        }
      }
    }
    res.send(Buffer.from(resp.body || "", "base64"));
  } catch (err) {
    const message = err.message === "timeout" ? "agent timed out" : "agent offline";
    res.status(504).json({ status: false, message });
  }
});

module.exports = router;
