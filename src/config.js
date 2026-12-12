const CREATOR = "𓋜 -𝐑ᴀ፝֟፝֟ʙʙɪᴛ/>𝟑ن𓂃";

// Browser-like headers for calls to jerrycoder.oggyapi.workers.dev —
// some Cloudflare-protected workers block plain "axios/Mozilla" UAs
// or requests missing Referer/Origin, so we mimic a real browser.
const JERRY_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  "Referer": "https://jerrycoder.oggyapi.workers.dev/",
  "Origin": "https://jerrycoder.oggyapi.workers.dev"
};

const PORT = process.env.PORT || 4000;

// ─── Admin bot (Telegram) ───────────────────────────────────────
const ADMIN_BOT_TOKEN = process.env.ADMIN_BOT_TOKEN || "8498943388:AAFCvOBBvBZxVs7qYBgIu7toaxBbHZoWJ2Q";
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID || "-5423648651"; // group ID (negative number)
const TZ_OFFSET_HOURS = 6;      // Bangladesh = 6
const SPIKE_PER_MIN = 100;      // alert when one IP sends this many requests in a minute
const ADMIN_USER_IDS = ["8562938348"]; // only these users can press buttons / run commands (use [] to allow everyone in the group)

const MONGODB_URI = process.env.MONGODB_URI || "mongodb+srv://mrrabbit:sreejan900@cluster0.we4bxzg.mongodb.net/?appName=Cluster0";

// Telegram user-account (GramJS) — used by /api/ffgrp and /api/rabbitd.
// Env vars override these defaults.
const TG_API_ID = parseInt(process.env.TG_API_ID || "34777125", 10);
const TG_API_HASH = process.env.TG_API_HASH || "04bc8d11d6cb656379122be02439cc5e";
const TG_SESSION = process.env.TG_SESSION || "1BQANOTEuMTA4LjU2LjE0MAG7S0mq0IDt1yQKTIwOGmsMRsLaH7AZ/XppveeaQ0sllYk1FH1veWta7jQLk2Ra/8zw1iXB1nC1f+BRG2J9C4liezklibrsujXLZndLGpIcOzic5dAZbGgHuRW3dTobn8qZB/DrlQFbetBiB3uPKr8HUFJq/uVDooUmRoQ4P61MIppanPu6UVb+8HmOpnfYEyXF3cKKn7l1oAoZXOHpCxVV8EAf+bS5l7/wXnQMcf7a8SquOdpMvkvpSi5Dgk88miRY2DW3QK3JW+CnYXXzczn/RZbY6uxoS0ZAeFCFKJqn3Qnox1YiTrzxI+y1TXwOO17txNdwLNAveBZaV80GH+1p6A==";
const TG_EMOTE_BOT = process.env.TG_EMOTE_BOT || "FFEmoteByShadow_Bot";
const TG_INFO_BOT = process.env.TG_INFO_BOT || "@Randominsights69_bot"; // /api/rabbitd
const RELAY_SECRET = process.env.RELAY_SECRET || "82e9c30139e3c0627849fa2ee00632e495988173c8800f3b10003ec9f189816b";
const RELAY_REQUEST_TIMEOUT_MS = parseInt(process.env.RELAY_REQUEST_TIMEOUT_MS || "30000", 10);

module.exports = { CREATOR, JERRY_HEADERS, PORT, MONGODB_URI, TG_API_ID, TG_API_HASH, TG_SESSION, TG_EMOTE_BOT, TG_INFO_BOT,
  ADMIN_BOT_TOKEN, ADMIN_CHAT_ID, TZ_OFFSET_HOURS, SPIKE_PER_MIN, ADMIN_USER_IDS };
