const userRepository = require("../repositories/user-repository");
const { hashPassword, verifyPassword, validatePasswordPolicy } = require("../utils/password");
const { normalizeEmail, validateDisplayName } = require("../utils/validation");

class AuthenticationError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function register(pool, input) {
  const email = normalizeEmail(input?.email);
  const displayName = typeof input?.displayName === "string" ? input.displayName.trim() : "";
  const displayNameError = validateDisplayName(displayName);
  const passwordError = validatePasswordPolicy(input?.password);

  if (!email) throw new AuthenticationError("INVALID_EMAIL", "Invalid email address");
  if (displayNameError) throw new AuthenticationError("INVALID_DISPLAY_NAME", displayNameError);
  if (passwordError) throw new AuthenticationError("WEAK_PASSWORD", passwordError);

  const passwordHash = hashPassword(input.password);

  try {
    const user = await userRepository.createReaderUser(pool, {
      email,
      displayName,
      passwordHash,
    });
    return {
      id: user.id,
      email: user.email,
      roles: user.roles,
      status: "registered",
    };
  } catch (error) {
    if (error.code === "ACCOUNT_EXISTS" || error.code === "23505") {
      throw new AuthenticationError(
        "REGISTRATION_UNAVAILABLE",
        "Registration could not be completed",
        409
      );
    }
    throw error;
  }
}

async function verifyCredentials(pool, input) {
  const email = normalizeEmail(input?.email);
  if (!email || typeof input?.password !== "string") {
    throw new AuthenticationError(
      "INVALID_CREDENTIALS",
      "Email or password is incorrect",
      401
    );
  }

  const user = await userRepository.findCredentialByEmail(pool, email);
  if (!user || user.deleted_at || user.account_status !== "active") {
    throw new AuthenticationError(
      "INVALID_CREDENTIALS",
      "Email or password is incorrect",
      401
    );
  }

  if (!verifyPassword(input.password, user.password_hash)) {
    throw new AuthenticationError(
      "INVALID_CREDENTIALS",
      "Email or password is incorrect",
      401
    );
  }

  await userRepository.recordSuccessfulLogin(pool, user.id);
  const roles = await userRepository.getUserRoles(pool, user.id);

  return {
    id: user.id,
    email: user.email,
    roles,
  };
}

module.exports = { AuthenticationError, register, verifyCredentials };
