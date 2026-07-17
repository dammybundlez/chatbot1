import validator from "validator";

const PASSWORD_MIN_LENGTH = 8;

export function validatePassword(password) {
  const errors = [];
  if (!password || password.length < PASSWORD_MIN_LENGTH) {
    errors.push(`Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }
  if (!/[A-Z]/.test(password)) {
    errors.push("Password must contain an uppercase letter");
  }
  if (!/[a-z]/.test(password)) {
    errors.push("Password must contain a lowercase letter");
  }
  if (!/[0-9]/.test(password)) {
    errors.push("Password must contain a number");
  }
  return errors;
}

export function validateEmail(email) {
  return validator.isEmail(email);
}

export function sanitizeString(str) {
  return validator.escape(validator.trim(str || ""));
}

export function sanitizeEmail(email) {
  return validator.normalizeEmail(validator.trim(email || ""));
}

const ALLOWED_FILE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp", "audio/ogg", "audio/mpeg", "audio/mp3", "video/mp4"];
const MAX_FILE_SIZE = 20 * 1024 * 1024;

export function validateMedia(mimeType, size) {
  if (!ALLOWED_FILE_TYPES.includes(mimeType)) {
    return { valid: false, error: `Unsupported file type: ${mimeType}` };
  }
  if (size > MAX_FILE_SIZE) {
    return { valid: false, error: `File too large. Max ${MAX_FILE_SIZE / 1024 / 1024}MB` };
  }
  return { valid: true };
}
