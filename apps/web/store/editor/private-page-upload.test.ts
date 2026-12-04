/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EFileAssetType } from "@plane/types";
import { FileService } from "@/services/file.service";
import { FileUploadService } from "@/services/file-upload.service";

describe("scoped project page TXT uploads", () => {
  const page = { entity_type: EFileAssetType.PAGE_DESCRIPTION, entity_identifier: "page" };
  const issue = { entity_type: EFileAssetType.ISSUE_DESCRIPTION, entity_identifier: "item" };
  const response = { status: 200, statusText: "OK", headers: {}, config: { headers: new AxiosHeaders() } };

  afterEach(() => vi.restoreAllMocks());

  it("signs verified empty-MIME TXT, uploads the original bytes, then confirms the asset", async () => {
    const file = new File(["Notes 页面\r\n"], "notes.txt");
    const service = new FileService();
    const data = { asset_id: "asset", upload_data: { url: "https://upload.example/", fields: { key: "signed-key" } } };
    const sign = vi.spyOn(service, "post").mockResolvedValue({ ...response, data });
    const upload = vi.spyOn(FileUploadService.prototype, "uploadFile").mockResolvedValue(undefined);
    const confirm = vi.spyOn(service, "patch").mockResolvedValue({ ...response, data: undefined, status: 204 });

    expect(await service.uploadProjectAsset("ws", "project", page, file)).toEqual(data);
    expect(sign).toHaveBeenCalledExactlyOnceWith("/api/assets/v2/workspaces/ws/projects/project/", {
      ...page,
      name: "notes.txt",
      type: "text/plain",
      size: file.size,
    });
    expect(upload).toHaveBeenCalledExactlyOnceWith(data.upload_data.url, expect.any(FormData), undefined);
    expect(upload.mock.calls[0][1].get("file")).toEqual(file);
    expect(confirm).toHaveBeenCalledExactlyOnceWith("/api/assets/v2/workspaces/ws/projects/project/asset/");
    expect(sign.mock.invocationCallOrder[0]).toBeLessThan(upload.mock.invocationCallOrder[0]);
    expect(upload.mock.invocationCallOrder[0]).toBeLessThan(confirm.mock.invocationCallOrder[0]);
  });

  it("rejects invalid page TXT before signing and does not enable TXT in issue uploads", async () => {
    const service = new FileService();
    const sign = vi.spyOn(service, "post").mockRejectedValue({ response: { data: "invalid_asset_type" } });
    const disguised = new File(["<html>wrong format</html>"], "notes.txt", { type: "text/plain" });
    await expect(service.uploadProjectAsset("ws", "project", page, disguised)).rejects.toThrow("Invalid plain-text");
    expect(sign).not.toHaveBeenCalled();

    const plain = new File(["Ordinary text"], "notes.txt", { type: "text/plain" });
    await expect(service.uploadProjectAsset("ws", "project", issue, plain)).rejects.toBe("invalid_asset_type");
    expect(sign).toHaveBeenCalledExactlyOnceWith("/api/assets/v2/workspaces/ws/projects/project/", {
      ...issue,
      name: "notes.txt",
      type: "",
      size: plain.size,
    });
  });
});
