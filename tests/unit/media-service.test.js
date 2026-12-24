const test = require("node:test");
const assert = require("node:assert/strict");
const { randomToken, hashToken } = require("../../src/utils/crypto");
const mediaService = require("../../src/services/media-service");

test("media service exports createMedia, getMedia, listMedia, updateMedia, deleteMedia", () => {
  assert.equal(typeof mediaService.createMedia, "function");
  assert.equal(typeof mediaService.getMedia, "function");
  assert.equal(typeof mediaService.listMedia, "function");
  assert.equal(typeof mediaService.updateMedia, "function");
  assert.equal(typeof mediaService.deleteMedia, "function");
  assert.equal(typeof mediaService.registerPdfDocument, "function");
  assert.equal(typeof mediaService.getPdfDocument, "function");
});

test("ALLOWED_MIME_TYPES contains expected MIME types", () => {
  assert.equal(mediaService.ALLOWED_MIME_TYPES.has("image/jpeg"), true);
  assert.equal(mediaService.ALLOWED_MIME_TYPES.has("image/png"), true);
  assert.equal(mediaService.ALLOWED_MIME_TYPES.has("image/webp"), true);
  assert.equal(mediaService.ALLOWED_MIME_TYPES.has("image/gif"), true);
  assert.equal(mediaService.ALLOWED_MIME_TYPES.has("application/pdf"), true);
  assert.equal(mediaService.ALLOWED_MIME_TYPES.has("text/plain"), false);
});

test("validateMimeType rejects unsupported types", async () => {
  await assert.rejects(
    mediaService.createMedia(null, {
      ownerId: "user-1",
      originalFilename: "test.txt",
      mimeType: "text/plain",
      fileSizeBytes: 100,
    }),
    (error) => error.code === "UNSUPPORTED_MEDIA_TYPE" && error.status === 400
  );
});

test("validateFileSize rejects oversized files", async () => {
  await assert.rejects(
    mediaService.createMedia(null, {
      ownerId: "user-1",
      originalFilename: "test.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: mediaService.MAX_FILE_SIZE_BYTES + 1,
    }),
    (error) => error.code === "FILE_TOO_LARGE" && error.status === 413
  );
});

test("generateObjectKey produces unique keys", () => {
  const key1 = mediaService.generateObjectKey("test.pdf", "application/pdf");
  const key2 = mediaService.generateObjectKey("test.pdf", "application/pdf");
  assert.equal(typeof key1, "string");
  assert.equal(typeof key2, "string");
  assert.notEqual(key1, key2);
  assert.equal(key1.startsWith("media/"), true);
  assert.equal(key1.endsWith(".pdf"), true);
});

test("createMedia and getMedia require valid parameters", async () => {
  await assert.rejects(
    mediaService.createMedia(null, {
      ownerId: "user-1",
      originalFilename: "test.txt",
      mimeType: "text/plain",
      fileSizeBytes: 100,
    }),
    (error) => error.code === "UNSUPPORTED_MEDIA_TYPE"
  );
});
