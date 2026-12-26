const express = require("express");
const pool = require("../database/pool");
const mediaService = require("../services/media-service");
const { requireSession, optionalSession } = require("../middleware/authentication");
const { requirePermission } = require("../middleware/require-permission");
const { requireExpectedOrigin } = require("../middleware/origin");
const { normalizeEmail } = require("../utils/validation");

const router = express.Router();

router.use(requireExpectedOrigin);

// GET /api/v1/media — list media (public for public, authenticated for private)
router.get("/", async (req, res, next) => {
  try {
    const viewer = req.auth || { user: { roles: [], id: null } };
    const result = await mediaService.listMedia(pool, {
      limit: req.query.limit,
      offset: req.query.offset,
      status: req.query.status,
      visibility: req.query.visibility,
      ownerId: req.query.author,
      viewer,
    });
    return res.status(200).json(result);
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/media — register media metadata (authenticated)
router.post("/", requireSession, async (req, res, next) => {
  try {
    const {
      originalFilename,
      mimeType,
      fileSizeBytes,
      sha256Checksum,
      storageProvider,
      visibility,
      articleId,
      processingStatus,
      objectKey,
    } = req.body || {};

    if (!originalFilename || !mimeType || typeof fileSizeBytes !== "number") {
      return res.status(400).json({ error: "originalFilename, mimeType, and fileSizeBytes are required" });
    }

    let media;
    try {
      media = await mediaService.createMedia(pool, {
        ownerId: req.auth.user.id,
        originalFilename,
        mimeType,
        fileSizeBytes,
        sha256Checksum,
        storageProvider,
        visibility,
        articleId,
        processingStatus,
        objectKey,
      });
    } catch (error) {
      if (error instanceof mediaService.MediaError) {
        return res.status(error.status).json({ error: error.message });
      }
      throw error;
    }

    return res.status(201).json({
      status: "registered",
      media,
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/media/:id — get media metadata (owner or admin)
router.get(
  "/:id",
  optionalSession,
  async (req, res, next) => {
    try {
      const media = await mediaService.getMedia(pool, req.params.id);
    if (!media) {
      return res.status(404).json({ error: "Media not found" });
    }

    const viewer = req.auth || { user: { roles: [], id: null } };
    const isAdmin = viewer.user.roles && viewer.user.roles.includes("administrator");
    const isOwner = viewer.user.id && media.owner_id === viewer.user.id;

    if (media.visibility !== "public" && !isAdmin && !isOwner) {
      return res.status(404).json({ error: "Media not found" });
    }

    return res.status(200).json({ media });
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/media/:id — update media metadata (owner or admin)
router.patch("/:id", requireSession, async (req, res, next) => {
  try {
    const viewer = req.auth;
    const media = await mediaService.getMedia(pool, req.params.id);
    if (!media) {
      return res.status(404).json({ error: "Media not found" });
    }

    const isAdmin = viewer.user.roles && viewer.user.roles.includes("administrator");
    const isOwner = viewer.user.id && media.owner_id === viewer.user.id;

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ error: "Cannot modify this media" });
    }

    let updated;
    try {
      updated = await mediaService.updateMedia(pool, req.params.id, req.body, viewer.user.id);
    } catch (error) {
      if (error instanceof mediaService.MediaError) {
        return res.status(error.status).json({ error: error.message });
      }
      throw error;
    }

    return res.status(200).json({
      status: "updated",
      media: updated,
    });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/v1/media/:id — delete media metadata (owner or admin)
router.delete("/:id", requireSession, async (req, res, next) => {
  try {
    const viewer = req.auth;
    const media = await mediaService.getMedia(pool, req.params.id);
    if (!media) {
      return res.status(404).json({ error: "Media not found" });
    }

    const isAdmin = viewer.user.roles && viewer.user.roles.includes("administrator");
    const isOwner = viewer.user.id && media.owner_id === viewer.user.id;

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ error: "Cannot delete this media" });
    }

    await mediaService.deleteMedia(pool, req.params.id, viewer.user.id);

    return res.status(200).json({ status: "deleted", mediaId: req.params.id });
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/media/:id/pdf — get PDF document metadata
router.get("/:id/pdf", async (req, res, next) => {
  try {
    const media = await mediaService.getMedia(pool, req.params.id);
    if (!media) {
      return res.status(404).json({ error: "Media not found" });
    }

    const viewer = req.auth || { user: { roles: [], id: null } };
    const isAdmin = viewer.user.roles && viewer.user.roles.includes("administrator");
    const isOwner = viewer.user.id && media.owner_id === viewer.user.id;

    if (media.visibility !== "public" && !isAdmin && !isOwner) {
      return res.status(404).json({ error: "Media not found" });
    }

    const pdf = await mediaService.getPdfDocument(pool, req.params.id);
    if (!pdf) {
      return res.status(404).json({ error: "PDF document not found" });
    }

    return res.status(200).json({
      media: {
        id: media.id,
        title: pdf.original_filename,
        mimeType: media.mime_type,
        fileSizeBytes: media.file_size_bytes,
        status: media.processing_status,
      },
      pdf: {
        id: pdf.id,
        title: pdf.title,
        pageCount: pdf.page_count,
        documentStatus: pdf.document_status,
        createdAt: pdf.created_at,
        updatedAt: pdf.updated_at,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/media/:id/pdf — register PDF document (owner or admin)
router.post("/:id/pdf", requireSession, async (req, res, next) => {
  try {
    const viewer = req.auth;
    const media = await mediaService.getMedia(pool, req.params.id);
    if (!media) {
      return res.status(404).json({ error: "Media not found" });
    }

    const isAdmin = viewer.user.roles && viewer.user.roles.includes("administrator");
    const isOwner = viewer.user.id && media.owner_id === viewer.user.id;

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ error: "Cannot modify this media" });
    }

    if (media.mime_type !== "application/pdf") {
      return res.status(400).json({ error: "Media is not a PDF document" });
    }

    const { title, pageCount } = req.body || {};

    let pdf;
    try {
      pdf = await mediaService.registerPdfDocument(pool, {
        mediaId: req.params.id,
        title,
        pageCount,
      });
    } catch (error) {
      if (error instanceof mediaService.MediaError) {
        return res.status(error.status).json({ error: error.message });
      }
      throw error;
    }

    return res.status(201).json({
      status: "registered",
      pdf: {
        id: pdf.id,
        mediaId: pdf.media_id,
        title: pdf.title,
        pageCount: pdf.page_count,
        documentStatus: pdf.document_status,
      },
    });
  } catch (error) {
    next(error);
  }
});

// PUT /api/v1/media/:id/upload — upload file data to storage (owner or admin)
router.put("/:id/upload", requireSession, express.raw({ type: "*/*", limit: "50mb" }), async (req, res, next) => {
  try {
    const viewer = req.auth;
    const media = await mediaService.getMedia(pool, req.params.id);
    if (!media) {
      return res.status(404).json({ error: "Media not found" });
    }

    const isAdmin = viewer.user.roles && viewer.user.roles.includes("administrator");
    const isOwner = viewer.user.id && media.owner_id === viewer.user.id;

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ error: "Cannot modify this media" });
    }

    const result = await mediaService.uploadMediaFile(pool, req.params.id, req.body, {
      contentType: req.get("content-type") || media.mime_type,
    });

    return res.status(200).json({
      status: "uploaded",
      mediaId: result.mediaId,
      objectKey: result.objectKey,
    });
  } catch (error) {
    if (error instanceof mediaService.MediaError) {
      return res.status(error.status).json({ error: error.message });
    }
    next(error);
  }
});

// GET /api/v1/media/:id/download — download file from storage (owner or admin)
router.get("/:id/download", requireSession, async (req, res, next) => {
  try {
    const viewer = req.auth;
    const media = await mediaService.getMedia(pool, req.params.id);
    if (!media) {
      return res.status(404).json({ error: "Media not found" });
    }

    const isAdmin = viewer.user.roles && viewer.user.roles.includes("administrator");
    const isOwner = viewer.user.id && media.owner_id === viewer.user.id;

    if (!isAdmin && !isOwner) {
      return res.status(403).json({ error: "Cannot download this media" });
    }

    const result = await mediaService.downloadMediaFile(pool, req.params.id);

    res.setHeader("Content-Type", result.contentType || media.mime_type);
    res.setHeader("Content-Length", result.contentLength);
    res.setHeader("Content-Disposition", `attachment; filename="${media.original_filename}"`);
    return res.status(200).send(result.data);
  } catch (error) {
    if (error instanceof mediaService.MediaError) {
      return res.status(error.status).json({ error: error.message });
    }
    next(error);
  }
});

module.exports = router;