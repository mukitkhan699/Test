const { withTransaction } = require("../database/transaction");
const { randomToken, hashToken } = require("../utils/crypto");
const { createStorageProvider } = require("../services/storage-service");

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);

const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

const VALID_TABLES = new Set(["media", "pdf_documents"]);

let storageProvider = null;

function getStorageProvider() {
  if (!storageProvider) {
    storageProvider = createStorageProvider({});
  }
  return storageProvider;
}

class MediaError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function validateTable(table) {
  if (!VALID_TABLES.has(table)) {
    const error = new Error("Invalid table");
    error.code = "INVALID_TABLE";
    error.status = 500;
    throw error;
  }
}

function validateMimeType(mimeType) {
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    const error = new Error("Unsupported media type");
    error.code = "UNSUPPORTED_MEDIA_TYPE";
    error.status = 400;
    throw error;
  }
}

function validateFileSize(fileSizeBytes) {
  if (typeof fileSizeBytes !== "number" || fileSizeBytes < 0) {
    const error = new Error("Invalid file size");
    error.code = "INVALID_FILE_SIZE";
    error.status = 400;
    throw error;
  }
  if (fileSizeBytes > MAX_FILE_SIZE_BYTES) {
    const error = new Error("File size exceeds maximum");
    error.code = "FILE_TOO_LARGE";
    error.status = 413;
    throw error;
  }
}

function generateObjectKey(originalFilename, mimeType) {
  const randomPart = randomToken(16);
  const extension = originalFilename.includes(".")
    ? originalFilename.slice(originalFilename.lastIndexOf("."))
    : "";
  return `media/${Date.now()}-${randomPart}${extension}`;
}

async function createMedia(pool, {
  ownerId,
  originalFilename,
  mimeType,
  fileSizeBytes,
  sha256Checksum = null,
  storageProvider = "backblaze_b2",
  visibility = "private",
  articleId = null,
  processingStatus = "pending",
  objectKey = null,
}) {
  validateMimeType(mimeType);
  validateFileSize(fileSizeBytes);

  return withTransaction(pool, async (client) => {
    const finalObjectKey = objectKey || generateObjectKey(originalFilename, mimeType);

    // Check for duplicate object key
    const existing = await client.query(
      `SELECT id FROM media WHERE object_key = $1 LIMIT 1`,
      [finalObjectKey]
    );
    if (existing.rowCount > 0) {
      const error = new Error("Object key already exists");
      error.code = "OBJECT_KEY_EXISTS";
      error.status = 409;
      throw error;
    }

    const result = await client.query(
      `INSERT INTO media
        (owner_id, article_id, original_filename, object_key, mime_type,
         file_size_bytes, sha256_checksum, storage_provider, visibility,
         processing_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, owner_id, article_id, original_filename, object_key,
                 mime_type, file_size_bytes, sha256_checksum, storage_provider,
                 visibility, processing_status, uploaded_at, updated_at`,
      [
        ownerId,
        articleId,
        originalFilename,
        finalObjectKey,
        mimeType,
        fileSizeBytes,
        sha256Checksum,
        storageProvider,
        visibility,
        processingStatus,
      ]
    );

    return result.rows[0];
  });
}

async function uploadMediaFile(pool, mediaId, data, options = {}) {
  const provider = getStorageProvider();
  if (!provider.isConfigured()) {
    const error = new Error("Storage provider not configured");
    error.code = "STORAGE_NOT_CONFIGURED";
    error.status = 503;
    throw error;
  }

  return withTransaction(pool, async (client) => {
    const existing = await client.query(
      `SELECT id, object_key, mime_type FROM media WHERE id = $1 LIMIT 1`,
      [mediaId]
    );

    if (existing.rowCount === 0) {
      const error = new Error("Media not found");
      error.code = "MEDIA_NOT_FOUND";
      error.status = 404;
      throw error;
    }

    const media = existing.rows[0];
    const objectKey = media.object_key || generateObjectKey(media.original_filename, media.mime_type);

    const uploadResult = await provider.upload(objectKey, data, {
      contentType: media.mime_type,
      ...options,
    });

    await client.query(
      `UPDATE media
       SET object_key = $1,
           updated_at = now()
       WHERE id = $2`,
      [objectKey, mediaId]
    );

    return {
      mediaId,
      objectKey,
      uploadResult,
    };
  });
}

async function downloadMediaFile(pool, mediaId) {
  const provider = getStorageProvider();
  if (!provider.isConfigured()) {
    const error = new Error("Storage provider not configured");
    error.code = "STORAGE_NOT_CONFIGURED";
    error.status = 503;
    throw error;
  }

  const media = await getMedia(pool, mediaId);
  if (!media) {
    const error = new Error("Media not found");
    error.code = "MEDIA_NOT_FOUND";
    error.status = 404;
    throw error;
  }

  const result = await provider.download(media.object_key);

  return {
    media,
    data: result.data,
    contentType: result.contentType,
    contentLength: result.contentLength,
  };
}

async function deleteMediaFile(pool, mediaId, actorId) {
  const provider = getStorageProvider();
  if (!provider.isConfigured()) {
    const error = new Error("Storage provider not configured");
    error.code = "STORAGE_NOT_CONFIGURED";
    error.status = 503;
    throw error;
  }

  return withTransaction(pool, async (client) => {
    const existing = await client.query(
      `SELECT id, object_key FROM media WHERE id = $1 LIMIT 1`,
      [mediaId]
    );

    if (existing.rowCount === 0) {
      const error = new Error("Media not found");
      error.code = "MEDIA_NOT_FOUND";
      error.status = 404;
      throw error;
    }

    const media = existing.rows[0];

    if (media.object_key) {
      try {
        await provider.delete(media.object_key);
      } catch (storageError) {
        // Log but don't fail the deletion if storage delete fails
        // The database record will still be deleted
      }
    }

    await client.query(`DELETE FROM media WHERE id = $1`, [mediaId]);

    await client.query(
      `INSERT INTO audit_logs
        (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
       VALUES ($1, $2, 'media', $3, $4, $5, $6)`,
      [
        actorId,
        "media.deleted",
        mediaId,
        JSON.stringify({ mediaId, objectKey: media.object_key }),
        null,
        null,
      ]
    );

    return { deleted: true, mediaId };
  });
}

async function getMedia(pool, mediaId) {
  const result = await pool.query(
    `SELECT id, owner_id, article_id, original_filename, object_key, mime_type,
            file_size_bytes, sha256_checksum, storage_provider, visibility,
            processing_status, uploaded_at, updated_at
     FROM media
     WHERE id = $1`,
    [mediaId]
  );
  if (result.rowCount === 0) {
    return null;
  }
  return result.rows[0];
}

async function listMedia(pool, {
  limit = 50, offset = 0, status, visibility, ownerId, viewer,
} = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const conditions = [];
  const params = [];
  let paramIndex = 1;

  const roles = viewer && viewer.user && viewer.user.roles ? viewer.user.roles : [];
  const isAdmin = roles.includes("administrator");
  const viewerUserId = viewer && viewer.user && viewer.user.id ? String(viewer.user.id) : null;

  if (!isAdmin) {
    if (viewerUserId) {
      conditions.push(`(visibility = 'public' OR owner_id = $${paramIndex})`);
      params.push(viewerUserId);
      paramIndex++;
    } else {
      conditions.push(`visibility = 'public'`);
    }
  }

  if (visibility) {
    conditions.push(`visibility = $${paramIndex}`);
    params.push(visibility);
    paramIndex++;
  }

  if (ownerId) {
    conditions.push(`owner_id = $${paramIndex}`);
    params.push(ownerId);
    paramIndex++;
  }

  if (status) {
    conditions.push(`processing_status = $${paramIndex}`);
    params.push(status);
    paramIndex++;
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const countResult = await pool.query(
    `SELECT COUNT(*)::int AS total FROM media ${where}`,
    params
  );
  const total = Number(countResult.rows[0].total);

  const result = await pool.query(
    `SELECT id, owner_id, article_id, original_filename, object_key, mime_type,
            file_size_bytes, sha256_checksum, storage_provider, visibility,
            processing_status, uploaded_at, updated_at
     FROM media ${where}
     ORDER BY uploaded_at DESC
     LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
    [...params, safeLimit, safeOffset]
  );

  return {
    media: result.rows,
    pagination: { limit: safeLimit, offset: safeOffset, total },
  };
}

async function updateMedia(pool, mediaId, updates, actorId) {
  const allowedFields = new Set([
    "title", "summary", "visibility", "processing_status",
  ]);

  const setParts = [];
  const params = [];
  let paramIndex = 1;

  for (const [field, value] of Object.entries(updates)) {
    if (!allowedFields.has(field)) continue;
    setParts.push(`${field} = $${paramIndex++}`);
    params.push(value);
  }

  if (setParts.length === 0) {
    const error = new Error("No updatable fields");
    error.code = "NO_UPDATABLE_FIELDS";
    error.status = 400;
    throw error;
  }

  return withTransaction(pool, async (client) => {
    const existing = await client.query(
      `SELECT id, owner_id FROM media WHERE id = $1 LIMIT 1`,
      [mediaId]
    );

    if (existing.rowCount === 0) {
      const error = new Error("Media not found");
      error.code = "MEDIA_NOT_FOUND";
      error.status = 404;
      throw error;
    }

    await client.query(
      `UPDATE media
       SET ${setParts.join(", ")}
       WHERE id = $${paramIndex}`,
      [...params, mediaId]
    );

    const updated = await client.query(
      `SELECT id, owner_id, article_id, original_filename, object_key, mime_type,
              file_size_bytes, sha256_checksum, storage_provider, visibility,
              processing_status, uploaded_at, updated_at
       FROM media
       WHERE id = $1`,
      [mediaId]
    );

    return updated.rows[0];
  });
}

async function deleteMedia(pool, mediaId, actorId) {
  return withTransaction(pool, async (client) => {
    const existing = await client.query(
      `SELECT id, owner_id FROM media WHERE id = $1 LIMIT 1`,
      [mediaId]
    );

    if (existing.rowCount === 0) {
      const error = new Error("Media not found");
      error.code = "MEDIA_NOT_FOUND";
      error.status = 404;
      throw error;
    }

    await client.query(
      `DELETE FROM media WHERE id = $1`,
      [mediaId]
    );

    await client.query(
      `INSERT INTO audit_logs
        (acting_user_id, action, entity_type, entity_id, metadata, ip_address, user_agent)
       VALUES ($1, $2, 'media', $3, $4, $5, $6)`,
      [
        actorId,
        "media.deleted",
        mediaId,
        JSON.stringify({ mediaId }),
        null,
        null,
      ]
    );

    return { deleted: true, mediaId };
  });
}

async function registerPdfDocument(pool, {
  mediaId,
  title,
  pageCount = null,
}) {
  return withTransaction(pool, async (client) => {
    // Verify media exists and is a PDF
    const media = await client.query(
      `SELECT id, mime_type FROM media WHERE id = $1 LIMIT 1`,
      [mediaId]
    );

    if (media.rowCount === 0) {
      const error = new Error("Media not found");
      error.code = "MEDIA_NOT_FOUND";
      error.status = 404;
      throw error;
    }

    if (media.rows[0].mime_type !== "application/pdf") {
      const error = new Error("Media is not a PDF document");
      error.code = "NOT_A_PDF";
      error.status = 400;
      throw error;
    }

    // Check for existing PDF document
    const existing = await client.query(
      `SELECT id FROM pdf_documents WHERE media_id = $1 LIMIT 1`,
      [mediaId]
    );

    if (existing.rowCount > 0) {
      const error = new Error("PDF document already exists for this media");
      error.code = "PDF_DOCUMENT_EXISTS";
      error.status = 409;
      throw error;
    }

    const result = await client.query(
      `INSERT INTO pdf_documents
        (media_id, title, page_count, document_status)
       VALUES ($1, $2, $3, 'pending')
       RETURNING id, media_id, title, page_count, document_status,
                 created_at, updated_at`,
      [mediaId, title, pageCount]
    );

    return result.rows[0];
  });
}

async function getPdfDocument(pool, mediaId) {
  const result = await pool.query(
    `SELECT pd.id, pd.media_id, pd.title, pd.page_count, pd.document_status,
            pd.created_at, pd.updated_at,
            m.original_filename, m.object_key, m.mime_type, m.file_size_bytes
     FROM pdf_documents pd
     JOIN media m ON pd.media_id = m.id
     WHERE pd.media_id = $1`,
    [mediaId]
  );

  if (result.rowCount === 0) {
    return null;
  }
  return result.rows[0];
}

module.exports = {
  MediaError,
  ALLOWED_MIME_TYPES,
  MAX_FILE_SIZE_BYTES,
  generateObjectKey,
  createMedia,
  getMedia,
  listMedia,
  updateMedia,
  deleteMedia,
  registerPdfDocument,
  getPdfDocument,
};
