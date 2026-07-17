import Conversation from "../models/Conversation.js";
import Message from "../models/Message.js";

export async function getConversationContext(userId, contact, limit = 6) {
  try {
    let conv = await Conversation.findOne({ userId, contact });
    if (!conv) return [];
    return conv.messages.slice(-limit).map(m => ({
      role: m.role,
      content: m.content
    }));
  } catch {
    return [];
  }
}

export async function saveConversationMessage(userId, contact, role, content, platform) {
  try {
    let conv = await Conversation.findOne({ userId, contact });
    if (!conv) {
      conv = new Conversation({ userId, contact, platform, messages: [] });
    }
    conv.messages.push({ role, content, timestamp: new Date() });
    if (conv.messages.length > 50) conv.messages = conv.messages.slice(-50);
    conv.updatedAt = new Date();
    await conv.save();
  } catch (e) {
    console.error("Save conv error:", e);
  }
}

export async function saveMessage(userId, platform, from, incoming, reply) {
  try {
    await new Message({ userId, platform, from, incoming, reply }).save();
  } catch (e) {
    console.error(`[${userId}] Save msg error:`, e.message);
  }
}
