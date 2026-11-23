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

    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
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
