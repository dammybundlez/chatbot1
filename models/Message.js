import mongoose from "mongoose";

const MessageSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  platform: { type: String, enum: ["whatsapp", "telegram"], required: true },
  from: { type: String, required: true },
  incoming: { type: String },
  reply: { type: String },
  createdAt: { type: Date, default: Date.now }
});

export default mongoose.model("Message", MessageSchema);
