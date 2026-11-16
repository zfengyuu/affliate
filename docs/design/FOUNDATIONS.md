# UI Foundations

## Source of truth

`components.json` selects the generated shadcn b0 `base-nova` preset with Base UI, Tailwind CSS v4, and Lucide icons. `src/index.css` remains the source of truth for the preset's semantic CSS variables, including the existing light and `.dark` values. Do not replace those values with a second Bòn Bon palette or add literal brand colors in components.

The brand layer is deliberately small: the Bòn Bon wordmark, Inter Variable typography already present in the preset, and semantic utility classes such as `bg-primary`, `text-muted-foreground`, `border-border`, and `ring-ring`. `src/styles/semantic-color-scheme.css` only declares the browser's light/dark `color-scheme`; it does not define or override color tokens.

## Shared components

Use the components in `src/components/ui/` before adding one-off controls:

- **Action and feedback:** `Button`, `Badge`, `Alert`, `AlertDialog`, `Dialog`, `Toast`, `Tooltip`, `Skeleton`, and `Separator`.
- **Forms:** `Field`, `FieldGroup`, `FieldLabel`, `FieldDescription`, `FieldError`, `Input`, `Textarea`, `Checkbox`, `RadioGroup`, `Select`, and `Switch`.
- **Data:** `Table`, `TableCaption`, `TableHeader`, `TableBody`, `TableRow`, `TableHead`, and `TableCell`.
- **Theme:** `ThemeSwitch` provides the labelled light/dark control and uses the existing `ThemeProvider`.

`UIProvider` supplies the toast and tooltip roots at the application level. Add `DialogTitle` to every dialog so its accessible name is announced; keep a `DialogClose` control inside modal content. Use a table caption to name the data. Associate field labels with controls and render validation feedback through `FieldError`. Decorative Lucide icons should be `aria-hidden`; icon-only controls need an accessible name.

## Keyboard and focus

Keep the generated `focus-visible` ring treatment. Do not remove focus outlines to achieve a visual style. The shared switch renders as a native button so Space and Enter activation work when it is not wrapped by a label. Modal dialogs use Base UI's default `modal={true}` behavior: focus moves into the dialog, cycles through its controls, and returns to the trigger when closed. The close control remains inside the popup for touch screen reader users.

## Contrast and theme checks

Keep foreground/background relationships semantic, including inside cards, popovers, primary/secondary/accent controls, and the sidebar. The contract test `src/components/ui/theme-contrast.test.ts` parses the actual b0 `:root` and `.dark` OKLCH values, converts them to sRGB, and checks the selected text/background pairs against WCAG AA's 4.5:1 normal-text threshold. The live axe smoke check should also include both light and dark `main` content. The shell navigation's existing link-name behavior is outside these shared foundations and should be reviewed with the shell task.

Run the shared primitive tests and token contrast check with `corepack pnpm@11.1.2 test`; the root test command includes both suites.
