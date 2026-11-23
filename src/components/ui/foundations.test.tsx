import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

import * as React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { AttributionStatus } from "@bonbon/contracts";
import { BatchRowTable } from "@/components/converter/batch-row-table";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { createToastManager, Toaster } from "@/components/ui/toast";

afterEach(() => cleanup());

describe("b0 shared UI foundations", () => {
  it("keeps the switch named, keyboard-operable, and visibly focused", async () => {
    const user = userEvent.setup();
    render(
      <FieldGroup>
        <Field orientation="horizontal">
          <Switch aria-label="Enable local alerts" />
        </Field>
      </FieldGroup>,
    );

    const toggle = screen.getByRole("switch", { name: "Enable local alerts" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.className).toContain("focus-visible:ring");

    await user.tab();
    expect(document.activeElement).toBe(toggle);
    await user.keyboard(" ");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.keyboard("{Enter}");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("associates form labels, helper copy, and validation errors", () => {
    render(
      <FieldGroup>
        <Field data-invalid>
          <FieldLabel htmlFor="account-name">Account name</FieldLabel>
          <Input id="account-name" aria-invalid="true" />
          <FieldDescription>Shown in this local workspace.</FieldDescription>
          <FieldError>Enter an account name.</FieldError>
        </Field>
      </FieldGroup>,
    );

    expect(
      screen.getByLabelText("Account name").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(screen.getByText("Shown in this local workspace.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "Enter an account name.",
    );
  });

  it("opens dialog content, closes with Escape, and restores the trigger", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>Open preferences</DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Workspace preferences</DialogTitle>
            <DialogDescription>
              Choose how the workspace appears.
            </DialogDescription>
          </DialogHeader>
          <Input aria-label="Workspace name" />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              Cancel
            </DialogClose>
            <Button>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );

    const trigger = screen.getByRole("button", { name: "Open preferences" });
    await user.click(trigger);

    const dialog = await screen.findByRole("dialog", {
      name: "Workspace preferences",
    });
    expect(dialog.querySelector("[data-slot='dialog-title']")).toBeTruthy();

    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it("traps focus and supports bidirectional Tab and Shift+Tab cycling inside open dialog", async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger>Open modal</DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Modal focus trap</DialogTitle>
            <DialogDescription>Testing focus cycling.</DialogDescription>
          </DialogHeader>
          <Input aria-label="Field one" />
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              Cancel
            </DialogClose>
            <Button>Confirm</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>,
    );

    const trigger = screen.getByRole("button", { name: "Open modal" });
    await user.click(trigger);

    const dialog = await screen.findByRole("dialog", {
      name: "Modal focus trap",
    });
    await waitFor(() =>
      expect(dialog.contains(document.activeElement)).toBe(true),
    );

    const input = screen.getByLabelText("Field one");
    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    const confirmButton = screen.getByRole("button", { name: "Confirm" });
    const closeButton = screen.getByRole("button", { name: "Close" });

    // Initial focus lands inside the dialog on the input
    expect(document.activeElement).toBe(input);

    // Forward Tab traversal through focusable dialog elements
    await user.tab();
    expect(document.activeElement).toBe(cancelButton);

    await user.tab();
    expect(document.activeElement).toBe(confirmButton);

    await user.tab();
    expect(document.activeElement).toBe(closeButton);

    // Reverse Shift+Tab traversal back through focusable dialog elements
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(confirmButton);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(cancelButton);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(input);

    // Forward Tab wrap: tabbing from last element (Close button) wraps focus back to first element (input)
    closeButton.focus();
    expect(document.activeElement).toBe(closeButton);
    await user.tab();
    await waitFor(() => expect(document.activeElement).toBe(input));

    // Reverse Shift+Tab wrap: Shift+Tabbing from first element (input) wraps focus back to last element (Close button)
    input.focus();
    expect(document.activeElement).toBe(input);
    await user.tab({ shift: true });
    await waitFor(() => expect(document.activeElement).toBe(closeButton));
  });

  it("shows toast notifications through the shared provider", async () => {
    const user = userEvent.setup();
    const manager = createToastManager();

    render(
      <Toaster toastManager={manager}>
        <Button
          onClick={() =>
            manager.add({
              title: "Saved locally",
              description: "Preferences are ready.",
              type: "success",
            })
          }
        >
          Save preferences
        </Button>
      </Toaster>,
    );

    await user.click(screen.getByRole("button", { name: "Save preferences" }));
    expect(await screen.findByText("Saved locally")).toBeTruthy();
    expect(await screen.findByText("Preferences are ready.")).toBeTruthy();
  });

  it("keeps table data in a semantic captioned table", () => {
    render(
      <Table>
        <TableCaption>Recent local activity</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Event</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell>Rule updated</TableCell>
            <TableCell>Ready</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );

    const table = screen.getByRole("table", { name: "Recent local activity" });
    expect(
      within(table).getByRole("columnheader", { name: "Event" }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("cell", { name: "Rule updated" }),
    ).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// TM-03 extension: WCAG 2.5.3 — Label in Name for copy buttons
// A copy button's aria-label must match or contain its visible text at every
// state so that voice-control users can activate it by speaking what they see.
// ---------------------------------------------------------------------------
describe("TM-03 WCAG 2.5.3 — copy-button dynamic aria-label", () => {
  it("updates aria-label to match visible label when copy state changes", async () => {
    const user = userEvent.setup();

    // Minimal stateful copy-button component matching the app's pattern
    function CopyButton() {
      const [copied, setCopied] = React.useState(false);
      const label = copied ? "Đã chép liên kết" : "Sao chép liên kết";
      return (
        <Button
          aria-label={label}
          onClick={() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
          size="icon-sm"
          variant="ghost"
        >
          {label}
        </Button>
      );
    }

    render(<CopyButton />);

    const btn = screen.getByRole("button", { name: "Sao chép liên kết" });
    // Initial: visible label = aria-label (WCAG 2.5.3)
    expect(btn.getAttribute("aria-label")).toBe("Sao chép liên kết");
    expect(btn.textContent).toContain("Sao chép liên kết");

    await user.click(btn);

    // After click: aria-label must match the new visible label
    const updated = screen.getByRole("button", { name: "Đã chép liên kết" });
    expect(updated.getAttribute("aria-label")).toBe("Đã chép liên kết");
    expect(updated.textContent).toContain("Đã chép liên kết");
  });

  it("verifies real app BatchRowTable copy button updates aria-label and contains visible text (WCAG 2.5.3)", async () => {
    const user = userEvent.setup();
    const mockRow = {
      id: "row-1",
      rawInput: "https://shopee.vn/product/123/456",
      isValid: true,
      shopId: "123",
      itemId: "456",
      canonicalUrl: "https://shopee.vn/product/123/456",
      affiliateUrl:
        "https://shopee.vn/universal-link/product/123/456?sub_id=campaign",
      affiliateId: "999999",
      subId: "campaign",
      attribution: AttributionStatus.UNVERIFIED,
    };

    function StatefulBatchTable() {
      const [copiedId, setCopiedId] = React.useState<string | null>(null);
      return (
        <BatchRowTable
          copiedRowId={copiedId}
          onCopyRow={(row) => setCopiedId(row.id)}
          rows={[mockRow]}
        />
      );
    }

    render(<StatefulBatchTable />);

    const copyBtn = screen.getByRole("button", {
      name: "Sao chép liên kết hàng 1",
    });
    // Initial: visible label is "Sao chép", aria-label contains visible text
    expect(copyBtn.textContent).toContain("Sao chép");
    expect(copyBtn.getAttribute("aria-label")).toBe("Sao chép liên kết hàng 1");
    expect(copyBtn.getAttribute("aria-label")!).toContain(
      copyBtn.textContent!.trim(),
    );

    await user.click(copyBtn);

    const updatedBtn = screen.getByRole("button", {
      name: "Đã chép liên kết hàng 1",
    });
    // Updated: visible label is "Đã chép", aria-label contains visible text
    expect(updatedBtn.textContent).toContain("Đã chép");
    expect(updatedBtn.getAttribute("aria-label")).toBe(
      "Đã chép liên kết hàng 1",
    );
    expect(updatedBtn.getAttribute("aria-label")!).toContain(
      updatedBtn.textContent!.trim(),
    );
  });
});

// ---------------------------------------------------------------------------
// TM-05: Token purity — zero hardcoded hex or unthemed colour utilities
// Scans src/components/ui/ source files and asserts there are no raw hex
// colour codes or unapproved Tailwind colour-palette classes.
// ---------------------------------------------------------------------------
describe("TM-05 token purity — no hardcoded colours in components/ui", () => {
  const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b(?![\w-])/g;
  // Unthemed Tailwind palette classes: bg-blue-500, text-slate-400, etc.
  // Excludes classes that use CSS-variable tokens (bg-primary, bg-background…)
  const UNTHEMED_COLOR_CLASS_RE =
    /(?:^|[\s"'`])((?:bg|text|border|ring|fill|stroke|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?=[\s"'`]|$)/g;

  function scanFile(filePath: string) {
    const src = readFileSync(filePath, "utf8");
    const hexMatches = [...src.matchAll(HEX_COLOR_RE)].map((m) => m[0]);
    const unthumedMatches = [...src.matchAll(UNTHEMED_COLOR_CLASS_RE)].map(
      (m) => m[1],
    );
    return { hexMatches, unthumedMatches };
  }

  const uiDir = resolve(process.cwd(), "src/components/ui");
  const sourceFiles = readdirSync(uiDir)
    .filter(
      (f: string) =>
        (f.endsWith(".tsx") || f.endsWith(".ts")) &&
        !f.endsWith(".test.tsx") &&
        !f.endsWith(".test.ts"),
    )
    .map((f: string) => resolve(uiDir, f));

  it.each(sourceFiles.map((fp: string) => [fp.split("/").pop()!, fp]))(
    "has no hardcoded hex or unthemed colour class in %s",
    (_, filePath) => {
      const { hexMatches, unthumedMatches } = scanFile(filePath as string);
      expect(
        hexMatches,
        `${filePath}: found hardcoded hex colours: ${hexMatches.join(", ")}`,
      ).toHaveLength(0);
      expect(
        unthumedMatches,
        `${filePath}: found unthemed colour utilities: ${unthumedMatches.join(", ")}`,
      ).toHaveLength(0);
    },
  );
});
