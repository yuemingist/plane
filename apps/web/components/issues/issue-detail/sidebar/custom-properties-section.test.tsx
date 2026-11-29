/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { makeObservable, observable, runInAction } from "mobx";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IIssueProperty, IIssuePropertyValueRow } from "@plane/types";
import { CustomPropertiesSection } from "./custom-properties-section";
import { CustomPropertyFields } from "@/components/issues/issue-modal/components/custom-property-fields";

const toastSpy = vi.fn();

vi.mock("@plane/blocks/toast", () => ({
  setToast: (...args: unknown[]) => toastSpy(...args),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({
    issue: {
      getIssueById: (issueId: string) => ({ id: issueId, type_id: "type-1" }),
    },
  }),
}));

vi.mock("@/hooks/store/use-issue-type", () => ({
  useIssueType: () => ({
    getTypeById: (typeId?: string | null) => (typeId ? { id: typeId, name: "Bug" } : undefined),
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    getProjectById: () => ({ id: "proj-1", is_issue_type_enabled: true }),
  }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    project: {
      getProjectMemberIds: () => [],
      getProjectMemberDetails: () => undefined,
    },
  }),
}));

function makeProperty(overrides: Partial<IIssueProperty> & { id: string; name: string }): IIssueProperty {
  return {
    description: "",
    property_type: "text",
    settings: { display_format: "single-line" },
    is_required: false,
    is_active: true,
    default_value: null,
    sort_order: 1,
    issue_type_bindings_count: 1,
    issue_type_bindings: [],
    project: "proj-1",
    workspace: "ws-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class MockIssuePropertyStore {
  boundProperties: IIssueProperty[] = [];
  issueValuesMap: Record<string, IIssuePropertyValueRow[] | undefined> = {};
  draftValues: Record<string, unknown> | null = null;
  typeBindingsFetched = true;

  fetchTypeProperties = vi.fn(async () => []);
  fetchIssuePropertyValuesImpl: (ws: string, proj: string, issueId: string) => Promise<IIssuePropertyValueRow[]> =
    async () => [];
  saveIssuePropertyValuesImpl: (
    ws: string,
    proj: string,
    issueId: string,
    values: Record<string, unknown>
  ) => Promise<IIssuePropertyValueRow[]> = async () => [];

  constructor() {
    makeObservable(this, {
      boundProperties: observable,
      issueValuesMap: observable,
      draftValues: observable,
      typeBindingsFetched: observable,
    });
  }

  getActiveBoundPropertiesByTypeId = () => this.boundProperties;
  areTypeBindingsFetched = () => this.typeBindingsFetched;
  getValuesByIssueId = (issueId: string) => this.issueValuesMap[issueId];

  fetchIssuePropertyValues = vi.fn(async (ws: string, proj: string, issueId: string) => {
    const rows = await this.fetchIssuePropertyValuesImpl(ws, proj, issueId);
    runInAction(() => {
      this.issueValuesMap[issueId] = rows;
    });
    return rows;
  });

  saveIssuePropertyValues = vi.fn(
    async (ws: string, proj: string, issueId: string, values: Record<string, unknown>) => {
      const rows = await this.saveIssuePropertyValuesImpl(ws, proj, issueId, values);
      runInAction(() => {
        this.issueValuesMap[issueId] = rows;
      });
      return rows;
    }
  );

  setDraftValue = vi.fn((propertyId: string, value: unknown) => {
    runInAction(() => {
      this.draftValues = { ...this.draftValues, [propertyId]: value };
    });
  });

  clearDraftValues = vi.fn(() => {
    runInAction(() => {
      this.draftValues = null;
    });
  });
}

let activeStore: MockIssuePropertyStore;

vi.mock("@/hooks/store/use-issue-property", () => ({
  useIssueProperty: () => activeStore,
}));

const textProp = makeProperty({
  id: "prop-text",
  name: "单行文本",
  property_type: "text",
  settings: { display_format: "single-line" },
});

const multiProp = makeProperty({
  id: "prop-multi",
  name: "多行文本",
  property_type: "text",
  settings: { display_format: "multi-line" },
});

const decimalProp = makeProperty({
  id: "prop-decimal",
  name: "数值属性",
  property_type: "decimal",
  settings: { format: "standard", decimal_places: 2 },
});

function renderSidebarSection(issueId = "issue-1") {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <CustomPropertiesSection workspaceSlug="ws-1" projectId="proj-1" issueId={issueId} disabled={false} />
    </SWRConfig>
  );
}

describe("P0-02 CustomPropertiesSection & IssuePropertyControl", () => {
  beforeEach(() => {
    toastSpy.mockClear();
    activeStore = new MockIssuePropertyStore();
    activeStore.boundProperties = [textProp, multiProp, decimalProp];
  });

  it("慢加载 + 无编辑失焦 = 0 写且加载完成后保留旧值", async () => {
    const fetchDeferred = createDeferred<IIssuePropertyValueRow[]>();
    activeStore.fetchIssuePropertyValuesImpl = () => fetchDeferred.promise;

    renderSidebarSection();

    const singleInput = screen.getByLabelText("单行文本") as HTMLInputElement;
    const multiInput = screen.getByLabelText("多行文本") as HTMLTextAreaElement;
    const decimalInput = screen.getByLabelText("数值属性") as HTMLInputElement;

    // 侧栏 placeholder 不重复属性名
    expect(singleInput.placeholder).toBe("common.none");
    expect(multiInput.placeholder).toBe("common.none");
    expect(decimalInput.placeholder).toBe("work_item_types.settings.properties.attributes.number.default.placeholder");

    // 值加载完成前控件禁用，即使触发 focus/blur 也不得提交写库
    expect(singleInput.disabled).toBe(true);
    expect(multiInput.disabled).toBe(true);
    expect(decimalInput.disabled).toBe(true);

    fireEvent.focus(singleInput);
    fireEvent.blur(singleInput);
    fireEvent.focus(multiInput);
    fireEvent.blur(multiInput);
    fireEvent.focus(decimalInput);
    fireEvent.blur(decimalInput);

    expect(activeStore.saveIssuePropertyValues).not.toHaveBeenCalled();

    // 慢加载最终返回既有服务端旧值
    await act(async () => {
      fetchDeferred.resolve([
        { property: textProp, value: "既有单行值" },
        { property: multiProp, value: "既有多行值" },
        { property: decimalProp, value: 42 },
      ]);
      await fetchDeferred.promise;
    });

    await waitFor(() => {
      expect(singleInput.disabled).toBe(false);
    });
    expect(singleInput.value).toBe("既有单行值");
    expect(multiInput.value).toBe("既有多行值");
    expect(decimalInput.value).toBe("42");

    // 加载完成后无编辑直接失焦，依然 0 写
    fireEvent.focus(singleInput);
    fireEvent.blur(singleInput);
    fireEvent.focus(multiInput);
    fireEvent.blur(multiInput);
    fireEvent.focus(decimalInput);
    fireEvent.blur(decimalInput);
    expect(activeStore.saveIssuePropertyValues).not.toHaveBeenCalled();
  });

  it("修改后失焦只写一次；规范化无变化（仅空白或改回原值）不写", async () => {
    activeStore.fetchIssuePropertyValuesImpl = async () => [
      { property: textProp, value: null },
      { property: multiProp, value: "初始多行" },
      { property: decimalProp, value: null },
    ];
    activeStore.saveIssuePropertyValuesImpl = async (_ws, _proj, _issueId, values) => [
      { property: textProp, value: values[textProp.id] ?? null },
      { property: multiProp, value: values[multiProp.id] ?? "初始多行" },
      { property: decimalProp, value: values[decimalProp.id] ?? null },
    ];

    renderSidebarSection();

    const singleInput = screen.getByLabelText("单行文本") as HTMLInputElement;
    const multiInput = screen.getByLabelText("多行文本") as HTMLTextAreaElement;
    const decimalInput = screen.getByLabelText("数值属性") as HTMLInputElement;

    // 侧栏 placeholder 不重复属性名
    expect(singleInput.placeholder).toBe("common.none");
    expect(multiInput.placeholder).toBe("common.none");
    expect(decimalInput.placeholder).toBe("work_item_types.settings.properties.attributes.number.default.placeholder");

    await waitFor(() => {
      expect(singleInput.disabled).toBe(false);
    });

    // 空值输入纯空白再失焦：规范化后仍为 null，不提交
    fireEvent.change(singleInput, { target: { value: "   " } });
    fireEvent.blur(singleInput);
    expect(activeStore.saveIssuePropertyValues).not.toHaveBeenCalled();
    expect(singleInput.value).toBe("");

    // 改多行再改回原值：不提交
    fireEvent.change(multiInput, { target: { value: "临时改动" } });
    fireEvent.change(multiInput, { target: { value: "初始多行" } });
    fireEvent.blur(multiInput);
    expect(activeStore.saveIssuePropertyValues).not.toHaveBeenCalled();

    // 实际修改单行后失焦：只写一次
    fireEvent.change(singleInput, { target: { value: "新单行值" } });
    fireEvent.blur(singleInput);
    await waitFor(() => {
      expect(activeStore.saveIssuePropertyValues).toHaveBeenCalledTimes(1);
    });
    expect(activeStore.saveIssuePropertyValues).toHaveBeenLastCalledWith("ws-1", "proj-1", "issue-1", {
      [textProp.id]: "新单行值",
    });

    // 再次无改动失焦：不重复提交
    fireEvent.blur(singleInput);
    expect(activeStore.saveIssuePropertyValues).toHaveBeenCalledTimes(1);

    // 数值输入 0 属于有效非空值，应提交 0
    fireEvent.change(decimalInput, { target: { value: "0" } });
    fireEvent.blur(decimalInput);
    await waitFor(() => {
      expect(activeStore.saveIssuePropertyValues).toHaveBeenCalledTimes(2);
    });
    expect(activeStore.saveIssuePropertyValues).toHaveBeenLastCalledWith("ws-1", "proj-1", "issue-1", {
      [decimalProp.id]: 0,
    });
  });

  it("显式清空成功：将已有值清空为 null 提交并刷新回空", async () => {
    activeStore.fetchIssuePropertyValuesImpl = async () => [
      { property: textProp, value: "待清空文本" },
      { property: multiProp, value: "待清空多行" },
      { property: decimalProp, value: 18.5 },
    ];
    activeStore.saveIssuePropertyValuesImpl = async (_ws, _proj, _issueId, values) => [
      { property: textProp, value: "prop-text" in values ? values["prop-text"] : "待清空文本" },
      { property: multiProp, value: "prop-multi" in values ? values["prop-multi"] : "待清空多行" },
      { property: decimalProp, value: "prop-decimal" in values ? values["prop-decimal"] : 18.5 },
    ];

    renderSidebarSection();

    const singleInput = screen.getByLabelText("单行文本") as HTMLInputElement;
    const decimalInput = screen.getByLabelText("数值属性") as HTMLInputElement;

    await waitFor(() => {
      expect(singleInput.value).toBe("待清空文本");
    });

    fireEvent.change(singleInput, { target: { value: "" } });
    fireEvent.blur(singleInput);

    await waitFor(() => {
      expect(activeStore.saveIssuePropertyValues).toHaveBeenCalledWith("ws-1", "proj-1", "issue-1", {
        [textProp.id]: null,
      });
    });
    expect(singleInput.value).toBe("");

    fireEvent.change(decimalInput, { target: { value: "" } });
    fireEvent.blur(decimalInput);

    await waitFor(() => {
      expect(activeStore.saveIssuePropertyValues).toHaveBeenCalledWith("ws-1", "proj-1", "issue-1", {
        [decimalProp.id]: null,
      });
    });
    expect(decimalInput.value).toBe("");
  });

  it("写入失败时回滚至服务端真实旧值并显示可见错误状态，且旧响应/旧失败不覆盖新状态", async () => {
    activeStore.fetchIssuePropertyValuesImpl = async () => [
      { property: textProp, value: "真实旧值" },
      { property: multiProp, value: null },
      { property: decimalProp, value: null },
    ];

    const firstReq = createDeferred<IIssuePropertyValueRow[]>();
    const secondReq = createDeferred<IIssuePropertyValueRow[]>();

    activeStore.saveIssuePropertyValuesImpl = vi
      .fn()
      .mockRejectedValueOnce({ error: "校验失败：禁止写入" })
      .mockReturnValueOnce(firstReq.promise)
      .mockReturnValueOnce(secondReq.promise);

    renderSidebarSection();

    const singleInput = screen.getByLabelText("单行文本") as HTMLInputElement;
    await waitFor(() => {
      expect(singleInput.value).toBe("真实旧值");
    });

    // 1. 写入失败：回滚为真实旧值 + 可见错误提示 + toast
    fireEvent.change(singleInput, { target: { value: "坏值" } });
    fireEvent.blur(singleInput);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toBe("校验失败：禁止写入");
    });
    expect(singleInput.value).toBe("真实旧值");
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        message: "校验失败：禁止写入",
      })
    );

    // 2. 并发竞态：第一次提交在途时再次提交新值，第二次先成功，第一次后失败也不得覆盖新值或报错
    fireEvent.change(singleInput, { target: { value: "中间值" } });
    fireEvent.blur(singleInput);
    await waitFor(() => {
      expect(activeStore.saveIssuePropertyValues).toHaveBeenCalledTimes(2);
    });

    fireEvent.change(singleInput, { target: { value: "最终值" } });
    fireEvent.blur(singleInput);
    await waitFor(() => {
      expect(activeStore.saveIssuePropertyValues).toHaveBeenCalledTimes(3);
    });

    await act(async () => {
      secondReq.resolve([
        { property: textProp, value: "最终值" },
        { property: multiProp, value: null },
        { property: decimalProp, value: null },
      ]);
      await secondReq.promise;
    });
    expect(singleInput.value).toBe("最终值");
    expect(screen.queryByRole("alert")).toBeNull();

    await act(async () => {
      firstReq.reject({ error: "旧请求超时" });
      await firstReq.promise.catch(() => {});
    });
    // 旧请求失败不得覆盖已经确认的 "最终值"，也不得弹出旧的 inline alert
    expect(singleInput.value).toBe("最终值");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("新建弹窗暂存路径（CustomPropertyFields）不回归", () => {
    const { unmount } = render(<CustomPropertyFields workspaceSlug="ws-1" projectId="proj-1" typeId="type-1" />);

    const singleInput = screen.getByLabelText("单行文本") as HTMLInputElement;
    const decimalInput = screen.getByLabelText("数值属性") as HTMLInputElement;

    // 未编辑失焦不污染 draftValues
    fireEvent.focus(singleInput);
    fireEvent.blur(singleInput);
    expect(activeStore.setDraftValue).not.toHaveBeenCalled();

    // 编辑后失焦暂存值
    fireEvent.change(singleInput, { target: { value: "新建草稿" } });
    fireEvent.blur(singleInput);
    expect(activeStore.setDraftValue).toHaveBeenCalledWith(textProp.id, "新建草稿");

    // 数值输入暂存
    fireEvent.change(decimalInput, { target: { value: "12.5" } });
    fireEvent.blur(decimalInput);
    expect(activeStore.setDraftValue).toHaveBeenCalledWith(decimalProp.id, 12.5);

    // 再显式清空已暂存的文本：同步将 draftValues 置回 null
    fireEvent.change(singleInput, { target: { value: "" } });
    fireEvent.blur(singleInput);
    expect(activeStore.setDraftValue).toHaveBeenCalledWith(textProp.id, null);

    // 卸载清理暂存
    unmount();
    expect(activeStore.clearDraftValues).toHaveBeenCalled();
  });
});
