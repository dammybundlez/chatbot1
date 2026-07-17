import fetch from "node-fetch";
import Webhook from "../models/Webhook.js";

export async function fireWebhook(userId, event, data) {
  try {
    const wh = await Webhook.findOne({ userId, enabled: true });
    if (!wh?.url) return;
    if (wh.events && wh.events.length > 0 && !wh.events.includes(event)) return;
    await fetch(wh.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, ...data, timestamp: new Date().toISOString() }),
      signal: AbortSignal.timeout(5000)
    }).catch(() => {});
  } catch {}
}
