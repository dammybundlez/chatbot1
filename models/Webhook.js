import mongoose from "mongoose";

const WebhookSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
  url: String,
  events: { type: [String], default: ["message"] },
  enabled: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

export default mongoose.model("Webhook", WebhookSchema);
