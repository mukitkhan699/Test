function normalizeEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 320) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) return null;
  return email;
}

function validateDisplayName(value) {
  if (typeof value !== "string") return "Display name is required";
  const name = value.trim();
  if (name.length < 2 || name.length > 100) {
    return "Display name must be between 2 and 100 characters";
  }
  if (/[\u0000-\u001F\u007F]/u.test(name)) {
    return "Display name contains invalid characters";
  }
  return null;
}

module.exports = { normalizeEmail, validateDisplayName };
