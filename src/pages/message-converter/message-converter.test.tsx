import axe from "axe-core";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterProvider } from "react-router/dom";

import { createTestRouter } from "@/app/router";
import { ThemeProvider } from "@/components/theme-provider";

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const writeText = vi.fn<(text: string) => Promise<void>>();

function renderPage() {
  return render(
    <ThemeProvider defaultTheme="light">
      <RouterProvider router={createTestRouter("/message-converter")} />
    </ThemeProvider>,
  );
}

async function enterMessageAndPreview(
  message = "Gửi link https://shopee.vn/product-i.12.34, xem thêm https://example.com/a?b=1.",
) {
  const user = userEvent.setup();
  Object.defineProperty(navigator.clipboard, "writeText", {
    configurable: true,
    value: writeText,
  });
  await user.type(screen.getByRole("textbox", { name: "Tin nhắn của bạn" }), message);
  await user.type(screen.getByRole("textbox", { name: "Affiliate ID" }), "123456789");
  await user.type(screen.getByRole("textbox", { name: "Sub ID" }), "message_test");
  await user.click(screen.getByRole("button", { name: "Xem trước thay đổi" }));
  return user;
}

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
  } else {
    Reflect.deleteProperty(navigator, "clipboard");
  }
});

describe("P03-T08 message converter", () => {
  it("renders the source and draft diff, preserving prose and external URLs", async () => {
    renderPage();
    await enterMessageAndPreview();

    const diff = screen.getByTestId("message-rewrite-diff");
    const source = screen.getByRole("textbox", { name: "Nội dung gốc" });
    const draft = screen.getByRole("textbox", { name: "Bản nháp sau chuyển đổi" });
    const status = screen.getByTestId("message-rewrite-status");

    expect({
      heading: within(diff).getByRole("heading", { name: "Xem trước thay đổi" }).textContent,
      source: (source as HTMLTextAreaElement).value,
      draft: (draft as HTMLTextAreaElement).value,
      status: status.textContent,
      attribution: screen.getByText(/UNVERIFIED · Chưa xác minh/u).textContent,
      linkRows: [
        within(screen.getByTestId("message-link-1")).getByText(/URL 1/u).textContent,
        within(screen.getByTestId("message-link-2")).getByText(/URL 2/u).textContent,
      ],
    }).toMatchInlineSnapshot(`
      {
        "attribution": "UNVERIFIED · Chưa xác minh",
        "draft": "Gửi link https://s.shopee.vn/an_redir?origin_link=https%3A%2F%2Fshopee.vn%2Fproduct-i.12.34&affiliate_id=123456789&sub_id=message_test, xem thêm https://example.com/a?b=1.",
        "heading": "Xem trước thay đổi",
        "linkRows": [
          "URL 1 · Đã tạo link nháp",
          "URL 2 · Giữ nguyên link ngoài Shopee",
        ],
        "source": "Gửi link https://shopee.vn/product-i.12.34, xem thêm https://example.com/a?b=1.",
        "status": "Đã tạo 1 link nháp Shopee.",
      }
    `);

    expect((draft as HTMLTextAreaElement).value).toContain("https://s.shopee.vn/an_redir?");
    expect((draft as HTMLTextAreaElement).value).toContain("https://example.com/a?b=1.");
    expect(screen.getByRole("button", { name: "Khôi phục bản gốc" }).hasAttribute("disabled")).toBe(false);
  });

  it("restores the original message with the undo action", async () => {
    renderPage();
    await enterMessageAndPreview();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Khôi phục bản gốc" }));

    expect((screen.getByRole("textbox", { name: "Bản nháp sau chuyển đổi" }) as HTMLTextAreaElement).value)
      .toBe("Gửi link https://shopee.vn/product-i.12.34, xem thêm https://example.com/a?b=1.");
    expect(screen.getByRole("button", { name: "Khôi phục bản gốc" }).hasAttribute("disabled")).toBe(true);
  });

  it("allows editing the draft and marks the manual edit", async () => {
    renderPage();
    const user = await enterMessageAndPreview("https://shopee.vn/product-i.12.34");
    const draft = screen.getByRole("textbox", { name: "Bản nháp sau chuyển đổi" });

    await user.clear(draft);
    await user.type(draft, "Nội dung đã chỉnh sửa");

    expect((draft as HTMLTextAreaElement).value).toBe("Nội dung đã chỉnh sửa");
    expect(screen.getByTestId("message-rewrite-status").textContent).toContain("đã được chỉnh sửa thủ công");
  });

  it("preserves the variant warning for a generated draft link", async () => {
    renderPage();
    await enterMessageAndPreview(
      "https://shopee.vn/product-i.12.34?extraParams=%7B%22display_model_id%22%3A%22999%22%7D",
    );

    expect(screen.getAllByText(/URL chuẩn hoá không giữ lựa chọn mẫu\/SKU/u)).toHaveLength(2);
    expect(screen.getByText(/UNVERIFIED · Chưa xác minh/u)).toBeTruthy();
  });

  it("copies only after the user clicks and reports actual clipboard success", async () => {
    renderPage();
    const user = await enterMessageAndPreview("https://shopee.vn/product-i.12.34");
    const draft = screen.getByRole("textbox", { name: "Bản nháp sau chuyển đổi" }) as HTMLTextAreaElement;
    const copyButton = screen.getByRole("button", { name: "Sao chép bản nháp tin nhắn" });

    expect(writeText).not.toHaveBeenCalled();
    expect(copyButton.hasAttribute("disabled")).toBe(false);
    expect(navigator.clipboard.writeText).toBe(writeText);
    await user.click(copyButton);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(draft.value));
    expect(screen.getByRole("button", { name: "Đã chép bản nháp tin nhắn" })).toBeTruthy();
    expect(screen.getByText("Đã sao chép bản nháp.").textContent).toContain("Đã sao chép bản nháp");
  });

  it("shows an accessible error when clipboard access fails", async () => {
    writeText.mockRejectedValueOnce(new Error("clipboard denied"));
    renderPage();
    const user = await enterMessageAndPreview("https://shopee.vn/product-i.12.34");
    await user.click(screen.getByRole("button", { name: "Sao chép bản nháp tin nhắn" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect((await screen.findByRole("alert")).textContent).toContain("Không thể sao chép");
    expect(screen.getByRole("button", { name: "Sao chép bản nháp tin nhắn" })).toBeTruthy();
  });

  it("keeps preview controls accessible with no axe violations", async () => {
    const { container } = renderPage();
    await enterMessageAndPreview();

    const unverifiedBadge = screen.getByText("UNVERIFIED · Chưa xác minh");
    expect(unverifiedBadge.hasAttribute("aria-label")).toBe(false);

    const results = await axe.run(container, {
      rules: { "color-contrast": { enabled: true } },
    });
    expect(results.violations.map(({ id, help }) => `${id} — ${help}`)).toEqual([]);
  });
});
