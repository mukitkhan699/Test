const crypto = require("node:crypto");

const ARGON2ID_PARAMETERS = Object.freeze({
  memory: 65536,
  passes: 3,
  parallelism: 4,
  tagLength: 32,
  saltLength: 16,
});

function validatePasswordPolicy(password) {
  if (typeof password !== "string") {
    return "Password is required";
  }
  if (password.length < 12) {
    return "Password must be at least 12 characters";
  }
  if (password.length > 128) {
    return "Password must not exceed 128 characters";
  }

  const categories = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /\d/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ].filter(Boolean).length;

  if (categories < 3) {
    return "Password must contain at least three character types";
  }
  return null;
}

function encodeBase64(value) {
  return Buffer.from(value).toString("base64").replace(/=+$/u, "");
}

function decodeBase64(value) {
  return Buffer.from(value, "base64");
}

function hashPassword(password) {
  if (validatePasswordPolicy(password)) {
    throw new Error("Invalid password");
  }

  const nonce = crypto.randomBytes(ARGON2ID_PARAMETERS.saltLength);
  const digest = crypto.argon2Sync("argon2id", {
    message: Buffer.from(password, "utf8"),
    nonce,
    memory: ARGON2ID_PARAMETERS.memory,
    passes: ARGON2ID_PARAMETERS.passes,
    parallelism: ARGON2ID_PARAMETERS.parallelism,
    tagLength: ARGON2ID_PARAMETERS.tagLength,
  });

  return `$argon2id$v=19$m=${ARGON2ID_PARAMETERS.memory},t=${ARGON2ID_PARAMETERS.passes},p=${ARGON2ID_PARAMETERS.parallelism}$${encodeBase64(nonce)}$${encodeBase64(digest)}`;
}

function verifyPassword(password, encodedHash) {
  if (typeof password !== "string" || typeof encodedHash !== "string") {
    return false;
  }

  const match = /^\$argon2id\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/u.exec(encodedHash);
  if (!match) return false;

  const [, version, memoryText, passesText, parallelismText, saltText, hashText] = match;
  if (version !== "19") return false;

  const memory = Number(memoryText);
  const passes = Number(passesText);
  const parallelism = Number(parallelismText);
  const nonce = decodeBase64(saltText);
  const expected = decodeBase64(hashText);

  if (!nonce.length || !expected.length || !Number.isSafeInteger(memory)
      || memory < 1024 || memory > 1048576
      || !Number.isSafeInteger(passes) || passes < 1 || passes > 10
      || !Number.isSafeInteger(parallelism) || parallelism < 1 || parallelism > 16) {
    return false;
  }

  const actual = crypto.argon2Sync("argon2id", {
    message: Buffer.from(password, "utf8"),
    nonce,
    memory,
    passes,
    parallelism,
    tagLength: expected.length,
  });
  return crypto.timingSafeEqual(actual, expected);
}

module.exports = {
  ARGON2ID_PARAMETERS,
  validatePasswordPolicy,
  hashPassword,
  verifyPassword,
};
