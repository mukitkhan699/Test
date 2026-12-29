// ZUNARI Knowledge Hub — Email transport interface
//
// Defines the replaceable email transport contract used by the auth
// token service. Providers (e.g. Gmail API) implement this interface so
// that token-service.js and the auth routes remain provider-agnostic.

class EmailTransportError extends Error {
  constructor(code, message, status = 500, isRetryable = false, shouldRevoke = false) {
    super(message);
    this.code = code;
    this.status = status;
    this.isRetryable = isRetryable;
    this.shouldRevoke = shouldRevoke;
    this.name = "EmailTransportError";
  }
}

class EmailTransport {
  // Send an email. Returns { accepted: true } when the transport has
  // accepted the message for delivery. Delivery to the final inbox is
  // not confirmed by a 200 response from most transport APIs.
  //
  // Throws EmailTransportError on failure. Permanent errors
  // (isRetryable: false) indicate the message was definitely not sent
  // and the associated token may be revoked. Temporary errors
  // (isRetryable: true) indicate an ambiguous or transient failure;
  // the message MAY have been delivered, so the token must NOT be
  // revoked.
  async send({ to, subject, html, text }) {
    throw new Error("Not implemented");
  }

  // Whether this transport is enabled and configured.
  isEnabled() {
    return false;
  }
}

module.exports = {
  EmailTransport,
  EmailTransportError,
};
