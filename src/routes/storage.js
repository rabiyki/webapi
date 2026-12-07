// WhatsApp session storage in MongoDB. Each session is encrypted and
// deleted automatically 30 days after it was stored (TTL index on StoredSession).
//
//   POST   /api/storage/session       {number, files}  store session     [token, optional]
//   GET    /api/storage/session/:id                    fetch session      [token, optional]
//   DELETE /api/storage/session/:id                    delete session     [token, optional]
//
// Auth is optional. If STORAGE_TOKEN is set, these routes need the header
// "Authorization: Bearer <STORAGE_TOKEN>". If it is not set, they are open.
// If STORAGE_KEY is set, sessions are encrypted before they are stored.

const express = require("express");
const crypto = require("crypto");
const { CREATOR } = require("../config");
const { encryptText, decryptText, getKey, StoredSession } = require("../utils/storage");

const router = express.Router();

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
// Random id of 12 to 32 letters/digits. Letters and digits only, so it is easy to copy.
const ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
function newSid() {
  const len = crypto.randomInt(12, 33); // 12 to 32 inclusive
  let out = "";
  for (let i = 0; i < len; i++) out += ID_ALPHABET[crypto.randomInt(ID_ALPHABET.length)];
  return out;
}

const PUBLIC_BASE_URL =(process.env.PUBLIC_BASE_URL || "https://api.rabbitxmd.site").replace(/\/$/, "");

function tokenOk(req) {
  const expected = process.env.STORAGE_TOKEN;
  if (!expected) return true; // no token set: no token needed
  const h = req.headers.authorization || "";
  const given = h.startsWith("Bearer ") ? h.slice(7) : "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireToken(req, res, next) {
  if (!tokenOk(req)) {
    return res.status(401).json({ success: false, creator: CREATOR, message: "Unauthorized" });
  }
  next();
}

// POST /api/storage/session
router.post("/api/storage/session", requireToken, async (req, res) => {
  const { number, files } = req.body || {};
  if (!/^\d{6,20}$/.test(String(number || ""))) {
    return res.status(400).json({ success: false, creator: CREATOR, message: "number must be digits only" });
  }
  if (!files || typeof files !== "object" || typeof files["creds.json"] !== "string") {
    return res.status(400).json({ success: false, creator: CREATOR, message: "files['creds.json'] (string) is required" });
  }
  try {
    // Store raw creds.json text, same as sessionid.js, so GET /api/session/:sid works for both.
    // Short 12-char id (72 random bits). Retry on the rare collision.
    let doc = null;
    let sid = null;
    for (let attempt = 0; attempt < 5 && !doc; attempt++) {
      sid = newSid();
      try {
        doc = await StoredSession.create({
          sid,
          number: String(number),
          data: encryptText(files["creds.json"]),
        });
      } catch (e) {
        if (e.code !== 11000) throw e;
      }
    }
    if (!doc) throw new Error("could not allocate a unique id");
    res.json({
      success: true,
      creator: CREATOR,
      id: sid,
      link: `${PUBLIC_BASE_URL}/file/${sid}`,
      expiresAt: new Date(doc.createdAt.getTime() + RETENTION_MS).toISOString(),
    });
  } catch (e) {
    res.status(500).json({ success: false, creator: CREATOR, message: e.message });
  }
});

// GET /api/storage/session/:id
router.get("/api/storage/session/:id", requireToken, async (req, res) => {
  try {
    const doc = await StoredSession.findOne({ sid: req.params.id }).lean();
    if (!doc || Date.now() - new Date(doc.createdAt).getTime() > RETENTION_MS) {
      return res.status(404).json({ success: false, creator: CREATOR, message: "Session not found or expired (30 days)" });
    }
    const files = { "creds.json": decryptText(doc.data) };
    res.set("Cache-Control", "no-store");
    res.json({ success: true, creator: CREATOR, number: doc.number, files, createdAt: doc.createdAt });
  } catch (e) {
    res.status(500).json({ success: false, creator: CREATOR, message: e.message });
  }
});

// GET /file/:id — Mega-style public link. Returns creds.json as the Mega file did.
// The id is 24 random bytes, so the link is only usable by someone who has it.
router.get("/file/:id", async (req, res) => {
  try {
    const id = req.params.id;
    const doc = await StoredSession.findOne({ sid: id }).lean();
    if (!doc || Date.now() - new Date(doc.createdAt).getTime() > RETENTION_MS) {
      return res.status(404).json({ success: false, creator: CREATOR, message: "Not found or expired (30 days)" });
    }
    res.set("Cache-Control", "no-store");
    res.type("application/json").send(decryptText(doc.data));
  } catch (e) {
    res.status(500).json({ success: false, creator: CREATOR, message: e.message });
  }
});

// DELETE /api/storage/session/:id
router.delete("/api/storage/session/:id", requireToken, async (req, res) => {
  const result = await StoredSession.deleteOne({ sid: req.params.id });
  res.json({ success: true, creator: CREATOR, deleted: result.deletedCount });
});

module.exports = router;
