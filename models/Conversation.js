import mongoose from "mongoose";

const ConversationSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  contact: { type: String, required: true },
  messages: [{
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: String,
    timestamp: { type: Date, default: Date.now }
  }],
  platform: { type: String, enum: ["whatsapp", "telegram"] },
  updatedAt: { type: Date, default: Date.now }
});

ConversationSchema.index({ userId: 1, contact: 1 });

export default mongoose.model("Conversation", ConversationSchema);
