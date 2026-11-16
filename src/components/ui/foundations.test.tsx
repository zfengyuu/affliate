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
