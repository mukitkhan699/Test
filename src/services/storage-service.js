const https = require("https");
const http = require("http");

const VALID_PROVIDERS = new Set(["backblaze_b2", "local"]);

class StorageError extends Error {
  constructor(code, message, status = 500) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * Provider-independent storage interface.
 * All storage providers must implement these methods.
 */
class StorageProvider {
  constructor() {
    if (this.constructor === StorageProvider) {
      throw new Error("StorageProvider is abstract");
    }
  }

  async upload(objectKey, data, options = {}) {
    throw new Error("Not implemented");
  }

  async download(objectKey) {
    throw new Error("Not implemented");
  }

  async delete(objectKey) {
    throw new Error("Not implemented");
  }

  async getMetadata(objectKey) {
    throw new Error("Not implemented");
  }

  async getPublicUrl(objectKey) {
    throw new Error("Not implemented");
  }

  async isConfigured() {
    return false;
  }
}

/**
 * Backblaze B2 storage provider using the B2 native API via Node.js built-in https module.
 * No external dependencies required.
 *
 * Required environment variables:
 *   B2_ENDPOINT      - B2 API endpoint (e.g., https://api.backblazeb2.com)
 *   B2_REGION        - B2 region (e.g., us-west-004)
 *   B2_BUCKET        - B2 bucket name
 *   B2_KEY_ID        - B2 key ID
 *   B2_APPLICATION_KEY - B2 application key
 */
class BackblazeB2Provider extends StorageProvider {
  constructor(options = {}) {
    super();
    this.endpoint = options.endpoint || process.env.B2_ENDPOINT;
    this.region = options.region || process.env.B2_REGION;
    this.bucket = options.bucket || process.env.B2_BUCKET;
    this.keyId = options.keyId || process.env.B2_KEY_ID;
    this.applicationKey = options.applicationKey || process.env.B2_APPLICATION_KEY;

    this._authToken = null;
    this._apiUrl = null;
    this._downloadUrl = null;
    this._tokenExpiresAt = null;
    this._authPromise = null;
  }

  isConfigured() {
    return Boolean(this.endpoint && this.bucket && this.keyId && this.applicationKey);
  }

  async _authorize() {
    if (this._authPromise) {
      return this._authPromise;
    }

    this._authPromise = this._doAuthorize();
    try {
      await this._authPromise;
    } catch (error) {
      this._authPromise = null;
      throw error;
    }
    return this._authPromise;
  }

  async _doAuthorize() {
    if (!this.keyId || !this.applicationKey) {
      throw new StorageError(
        "B2_CREDENTIALS_MISSING",
        "B2 key ID and application key are required",
        500
      );
    }

    const authString = Buffer.from(`${this.keyId}:${this.applicationKey}`).toString("base64");

    const response = await this._request({
      method: "POST",
      url: `${this.endpoint || "https://api.backblazeb2.com"}/b2api/v2/b2_authorize_account`,
      headers: { Authorization: `Basic ${authString}` },
      json: false,
    });

    if (response.statusCode !== 200) {
      throw new StorageError(
        "B2_AUTH_FAILED",
        `B2 authorization failed with status ${response.statusCode}`,
        500
      );
    }

    const data = JSON.parse(response.body);
    this._authToken = data.authorizationToken;
    this._apiUrl = data.apiUrl;
    this._downloadUrl = data.downloadUrl;
    this._tokenExpiresAt = new Date(Date.now() + 23 * 60 * 60 * 1000); // 23 hours safety margin
  }

  async _ensureAuth() {
    if (!this._authToken || !this._tokenExpiresAt || Date.now() >= this._tokenExpiresAt) {
      await this._authorize();
    }
  }

  async _request(options) {
    return new Promise((resolve, reject) => {
      const url = new URL(options.url);
      const isHttps = url.protocol === "https:";
      const lib = isHttps ? https : http;

      const requestOptions = {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + (url.search || ""),
        method: options.method,
        headers: {
          ...options.headers,
          "Content-Type": options.headers && options.headers["Content-Type"],
          "Content-Length": options.body ? Buffer.byteLength(options.body) : 0,
        },
      };

      const req = lib.request(requestOptions, (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          resolve({ statusCode: res.statusCode, headers: res.headers, body: data });
        });
      });

      req.on("error", (err) => {
        reject(new StorageError("B2_REQUEST_FAILED", err.message, 500));
      });

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    });
  }

  async upload(objectKey, data, options = {}) {
    await this._ensureAuth();

    const contentType = options.contentType || "application/octet-stream";
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data, "utf8");

    const response = await this._request({
      method: "POST",
      url: `${this._apiUrl}/b2api/v2/b2_upload_file/${this.bucket}`,
      headers: {
        Authorization: this._authToken,
        "X-Bz-File-Name": encodeURIComponent(objectKey),
        "Content-Type": contentType,
        "Content-Length": buffer.length,
        "X-Bz-Content-Sha1": require("crypto").createHash("sha1").update(data).digest("hex"),
      },
      body: buffer,
    });

    if (response.statusCode !== 200) {
      throw new StorageError(
        "B2_UPLOAD_FAILED",
        `B2 upload failed with status ${response.statusCode}`,
        response.statusCode >= 500 ? 502 : 400
      );
    }

    return JSON.parse(response.body);
  }

  async download(objectKey) {
    await this._ensureAuth();

    const response = await this._request({
      method: "GET",
      url: `${this._downloadUrl}/b2api/v2/b2_download_file_by_name/${this.bucket}/${encodeURIComponent(objectKey)}`,
      headers: { Authorization: this._authToken },
    });

    if (response.statusCode !== 200) {
      throw new StorageError(
        "B2_DOWNLOAD_FAILED",
        `B2 download failed with status ${response.statusCode}`,
        response.statusCode === 404 ? 404 : 502
      );
    }

    return {
      data: response.body,
      contentType: response.headers["content-type"],
      contentLength: response.headers["content-length"],
    };
  }

  async delete(objectKey) {
    await this._ensureAuth();

    // B2 delete_file requires fileId, not fileName. We need to get file info first.
    const metadata = await this.getMetadata(objectKey);
    if (!metadata) {
      return { deleted: false, reason: "not_found" };
    }

    const response = await this._request({
      method: "POST",
      url: `${this._apiUrl}/b2api/v2/b2_delete_file`,
      headers: {
        Authorization: this._authToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fileId: metadata.fileId,
        fileName: objectKey,
      }),
    });

    if (response.statusCode !== 200) {
      throw new StorageError(
        "B2_DELETE_FAILED",
        `B2 delete failed with status ${response.statusCode}`,
        response.statusCode >= 500 ? 502 : 400
      );
    }

    return { deleted: true, objectKey };
  }

  async getMetadata(objectKey) {
    await this._ensureAuth();

    const response = await this._request({
      method: "POST",
      url: `${this._apiUrl}/b2api/v2/b2_get_file_info`,
      headers: {
        Authorization: this._authToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ fileName: objectKey }),
    });

    if (response.statusCode === 404) {
      return null;
    }

    if (response.statusCode !== 200) {
      throw new StorageError(
        "B2_GET_METADATA_FAILED",
        `B2 get file info failed with status ${response.statusCode}`,
        response.statusCode >= 500 ? 502 : 400
      );
    }

    const data = JSON.parse(response.body);
    return {
      fileId: data.fileId,
      fileName: data.fileName,
      contentLength: Number(data.contentLength),
      contentType: data.contentType,
      uploadTimestamp: data.uploadTimestamp,
    };
  }

  async getPublicUrl(objectKey) {
    await this._ensureAuth();
    return `${this._downloadUrl}/file/${this.bucket}/${encodeURIComponent(objectKey)}`;
  }
}

/**
 * Factory function to create a storage provider based on configuration.
 */
function createStorageProvider(options = {}) {
  const providerType = options.provider || process.env.STORAGE_PROVIDER || "backblaze_b2";

  if (!VALID_PROVIDERS.has(providerType)) {
    throw new StorageError(
      "INVALID_STORAGE_PROVIDER",
      `Unknown storage provider: ${providerType}`,
      500
    );
  }

  if (providerType === "backblaze_b2") {
    return new BackblazeB2Provider(options);
  }

  throw new StorageError(
    "INVALID_STORAGE_PROVIDER",
    `Unknown storage provider: ${providerType}`,
    500
  );
}

module.exports = {
  StorageError,
  StorageProvider,
  BackblazeB2Provider,
  createStorageProvider,
  VALID_PROVIDERS,
};
