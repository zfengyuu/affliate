import { Moon, Sun } from "lucide-react";

import { useTheme } from "@/components/theme-provider";
import { Switch } from "@/components/ui/switch";
import "@/styles/semantic-color-scheme.css";

export function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  const isDark =
    theme === "dark" ||
    (theme === "system" && document.documentElement.classList.contains("dark"));

  return (
    <div className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2">
      <Sun aria-hidden="true" className="size-4 text-muted-foreground" />
      <Switch
        aria-label="Dark mode"
        checked={isDark}
        onCheckedChange={(checked) => setTheme(checked ? "dark" : "light")}
        title="Toggle dark mode"
      />
      <Moon aria-hidden="true" className="size-4 text-muted-foreground" />
    </div>
  );
}
