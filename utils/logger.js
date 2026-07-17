import pino from "pino";

const logger = pino({
  transport: {
    target: "pino/file",
    options: { destination: "./logs/app.log", mkdir: true }
  },
  level: process.env.LOG_LEVEL || "info",
  redact: ["req.headers.cookie", "req.headers.authorization"],
});

if (process.env.NODE_ENV !== "production") {
  logger.level = "debug";
}

export default logger;
