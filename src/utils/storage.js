// Encryption helpers for stored session creds.
// STORAGE_KEY env is optional: 32 random bytes, base64.
//   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
// With a key, creds are encrypted. Without one, they are stored as plain text.

const crypto = require("crypto");
const mongoose = require("mongoose");

const PLAIN = "plain:"; // marks a session stored without encryption

function getKey() {
  const raw = process.env.STORAGE_KEY;
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("STORAGE_KEY must be 32 bytes, base64 encoded");
  return key;
}

function encryptText(text) {
  const key = getKey();
  if (!key) return PLAIN + Buffer.from(text, "utf-8").toString("base64");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(text, "utf-8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

function decryptText(b64) {
  if (b64.startsWith(PLAIN)) return Buffer.from(b64.slice(PLAIN.length), "base64").toString("utf-8");
  const key = getKey();
  if (!key) throw new Error("This session is encrypted. Set STORAGE_KEY to read it.");
  const blob = Buffer.from(b64, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
  decipher.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([decipher.update(blob.subarray(28)), decipher.final()]).toString("utf-8");
}

// Encrypted session creds. MongoDB deletes each document 30 days after createdAt.
const StoredSession = mongoose.models.StoredSession || mongoose.model("StoredSession", new mongoose.Schema({
  sid:       { type: String, required: true, unique: true, index: true },
  number:    { type: String, required: true },
  data:      { type: String, required: true }, // base64(iv | authTag | ciphertext)
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 }
}));

module.exports = { encryptText, decryptText, getKey, StoredSession };
