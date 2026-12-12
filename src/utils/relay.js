const { WebSocketServer } = require("ws");
const crypto = require("crypto");
const { RELAY_SECRET, RELAY_REQUEST_TIMEOUT_MS } = require("../config");

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// RELAY — lets a panel register itself here over an outbound
// WebSocket connection, so it never needs its own public
// domain or IP. We just forward matching HTTP requests to it
// and send its response back, over that same socket.
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

const agents = new Map();  // agentId -> { ws, connectedAt }
const pending = new Map(); // requestId -> { resolve, timer }

function attachRelayWS(server) {
  const wss = new WebSocketServer({ server, path: "/relay/ws" });

  wss.on("connection", (ws) => {
    let agentId = null;
    let authenticated = false;

    ws.on("message", (raw) => {
      let data;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        return; // ignore junk frames
      }

      // ── auth handshake (first message only) ──
      if (!authenticated) {
        if (data.type === "auth" && data.secret === RELAY_SECRET && data.agentId) {
          agentId = String(data.agentId);

          // a second connection for the same agentId replaces the old one
          const prev = agents.get(agentId);
          if (prev && prev.ws !== ws && prev.ws.readyState === prev.ws.OPEN) {
            prev.ws.close();
          }

          authenticated = true;
          agents.set(agentId, { ws, connectedAt: Date.now() });
          ws.send(JSON.stringify({ type: "auth", status: "ok" }));
          console.log(`✅ Relay agent "${agentId}" connected`);
        } else {
          ws.send(JSON.stringify({ type: "auth", status: "fail" }));
          ws.close();
        }
        return;
      }

      // ── response to a previously forwarded request ──
      if (data.id && pending.has(data.id)) {
        const entry = pending.get(data.id);
        clearTimeout(entry.timer);
        pending.delete(data.id);
        entry.resolve(data);
      }
    });

    ws.on("close", () => {
      if (agentId && agents.get(agentId)?.ws === ws) {
        agents.delete(agentId);
        console.log(`❌ Relay agent "${agentId}" disconnected`);
      }
    });

    ws.on("error", () => {});
  });

  // drop any socket that died without a clean close event
  setInterval(() => {
    for (const [id, agent] of agents) {
      if (agent.ws.readyState !== agent.ws.OPEN) agents.delete(id);
    }
  }, 15000).unref();
}

function isAgentOnline(agentId) {
  const agent = agents.get(agentId);
  return !!(agent && agent.ws.readyState === agent.ws.OPEN);
}

function listAgents() {
  return [...agents.entries()].map(([id, a]) => ({
    agentId: id,
    online: a.ws.readyState === a.ws.OPEN,
    connectedAt: a.connectedAt
  }));
}

function forwardToAgent(agentId, { method, path, headers, body }) {
  return new Promise((resolve, reject) => {
    const agent = agents.get(agentId);
    if (!agent || agent.ws.readyState !== agent.ws.OPEN) {
      return reject(new Error("agent_offline"));
    }

    const id = crypto.randomBytes(8).toString("hex");

    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("timeout"));
    }, RELAY_REQUEST_TIMEOUT_MS);

    pending.set(id, { resolve, timer });

    agent.ws.send(JSON.stringify({
      id,
      method,
      path,
      headers,
      body: body && body.length ? body.toString("base64") : ""
    }));
  });
}

module.exports = { attachRelayWS, isAgentOnline, listAgents, forwardToAgent };
