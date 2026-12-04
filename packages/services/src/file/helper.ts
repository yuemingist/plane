/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// external imports
import { fileTypeFromBuffer } from "file-type";
// plane imports
import type { TFileMetaDataLite, TFileSignedURLResponse } from "@plane/types";
import { DANGEROUS_EXTENSIONS } from "@plane/constants";

/**
 * @description Filename validation - checks for double extensions and dangerous patterns
 * @param {string} filename
 * @returns {string | null} Error message if invalid, null if valid
 */
const validateFilename = (filename: string): string | null => {
  if (!filename || filename.trim().length === 0) {
    return "Filename cannot be empty";
  }

  // Check for dot files (e.g., .htaccess, .env)
  if (filename.startsWith(".")) {
    return "Hidden files (starting with dot) are not allowed";
  }

  // Check for path separators
  if (filename.includes("/") || filename.includes("\\")) {
    return "Filename cannot contain path separators";
  }

  const parts = filename.split(".");

  // Check for double extensions with dangerous patterns
  if (parts.length >= 3) {
    const secondLastExt = parts[parts.length - 2]?.toLowerCase() || "";
    if (DANGEROUS_EXTENSIONS.includes(secondLastExt)) {
      return "File has suspicious double extension";
    }
  }

  // Check if the actual extension is dangerous
  const extension = parts[parts.length - 1]?.toLowerCase() || "";
  if (DANGEROUS_EXTENSIONS.includes(extension)) {
    return `File extension '${extension}' is not allowed`;
  }

  return null;
};

/**
 * @description from the provided signed URL response, generate a payload to be used to upload the file
 * @param {TFileSignedURLResponse} signedURLResponse
 * @param {File} file
 * @returns {FormData} file upload request payload
 */
export const generateFileUploadPayload = (signedURLResponse: TFileSignedURLResponse, file: File): FormData => {
  const formData = new FormData();
  Object.entries(signedURLResponse.upload_data.fields).forEach(([key, value]) => formData.append(key, value));
  formData.append("file", file);
  return formData;
};

/**
 * @description Detect MIME type from file signature using file-type library
 * @param {File} file
 * @returns {Promise<string>} detected MIME type or empty string if unknown
 */
const detectMimeTypeFromSignature = async (file: File): Promise<string> => {
  try {
    // Read first 4KB which is usually sufficient for most file type detection
    const chunk = file.slice(0, 4096);
    const buffer = await chunk.arrayBuffer();
    const uint8Array = new Uint8Array(buffer);

    const fileType = await fileTypeFromBuffer(uint8Array);
    return fileType?.mime || "";
  } catch (_error) {
    return "";
  }
};

/**
 * @description Validate and detect the MIME type of a file using signature detection
 * Also performs basic security checks on filename
 * @param {File} file
 * @returns {Promise<string>} validated and detected MIME type
 */
const MAX_PAGE_PLAIN_TEXT_BYTES = 1024 * 1024;
const ACTIVE_FILENAME_PARTS = new Set([
  ...DANGEROUS_EXTENSIONS,
  "htm",
  "html",
  "xhtml",
  "svg",
  "xml",
  "js",
  "mjs",
  "css",
]);

async function isAllowedPagePlainText(file: File): Promise<boolean> {
  if (file.size === 0 || file.size > MAX_PAGE_PLAIN_TEXT_BYTES) return false;
  if (file.type !== "" && file.type !== "text/plain") return false;
  const name = file.name;
  // Only an ordinary basename. Reject decoded/encoded paths and active double extensions.
  if (name !== name.trim() || /^\.|[\\/:*?"<>|%\p{Cc}\p{Cf}]/u.test(name)) return false;
  const parts = name.toLowerCase().split(".");
  if (
    parts.length < 2 ||
    parts.pop() !== "txt" ||
    parts.some((part) => !part || ACTIVE_FILENAME_PARTS.has(part.trim()))
  )
    return false;

  try {
    // Validate all bytes of this bounded fallback, not just a potentially benign prefix.
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    // A plain-text attachment must not be executable markup/a script masked as TXT.
    return (
      text.trim().length > 0 &&
      !/[^\P{Cc}\t\r\n]/u.test(text) &&
      !/^\s*(?:<|#!)/u.test(text) &&
      !/<\s*(?:!doctype\b|\?xml\b|\/?(?:html|head|body|script|svg|iframe|object|embed|style)\b)/iu.test(text)
    );
  } catch {
    return false;
  }
}

const validateAndDetectFileType = async (file: File, allowPagePlainText: boolean): Promise<string> => {
  // Basic filename validation
  const filenameError = validateFilename(file.name);
  if (filenameError) {
    console.warn(`File validation warning: ${filenameError}`);
  }

  try {
    const signatureType = await detectMimeTypeFromSignature(file);
    const pageTxt = allowPagePlainText && /\.txt$/iu.test(file.name);
    // Detected binary signatures always win over the plaintext fallback. A binary
    // disguised as .txt is rejected instead of being reclassified as plain text.
    if (signatureType) return pageTxt ? "" : signatureType;
    if (pageTxt && !filenameError && (await isAllowedPagePlainText(file))) return "text/plain";
  } catch (_error) {
    console.warn("Error detecting file type from signature:", _error);
  }

  // fallback for unknown files
  return "";
};

/**
 * @description returns the necessary file meta data to upload a file
 * @param {File} file
 * @returns {Promise<TFileMetaDataLite>} payload with file info
 */
export const getFileMetaDataForUpload = async (
  file: File,
  { allowPagePlainText = false }: { allowPagePlainText?: boolean } = {}
): Promise<TFileMetaDataLite> => {
  const fileType = await validateAndDetectFileType(file, allowPagePlainText);
  return {
    name: file.name,
    size: file.size,
    type: fileType,
  };
};

/**
 * @description this function returns the assetId from the asset source
 * @param {string} src
 * @returns {string} assetId
 */
export const getAssetIdFromUrl = (src: string): string => {
  let url: URL;
  try {
    // read the key from a path normalised the way the browser normalises a request URL: query string
    // and hash dropped, dot segments and backslashes resolved (the base lets a relative source parse)
    url = new URL(src, "http://localhost");
  } catch {
    return "";
  }
  // paths of other schemes are not normalised that way
  if (!/^https?:$/.test(url.protocol)) return "";
  // drop a trailing slash (legacy URLs end in /<key>/) and keep the last path segment
  const assetUrl = url.pathname.replace(/\/$/, "").split("/").pop() ?? "";
  // the key is placed in an API path, so it must not carry an encoded path separator
  if (/%2f|%5c/i.test(assetUrl)) return "";
  return assetUrl;
};
