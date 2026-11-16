import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

export function CloseToTraySetting() {
  const [desktopAvailable] = useState(isTauri);
  const [enabled, setEnabled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    if (desktopAvailable) {
      void invoke<boolean>("get_close_to_tray_enabled")
        .then((value) => {
          if (active) setEnabled(value);
        })
        .catch(() => {
          if (active) setError(true);
        });
    }

    return () => {
      active = false;
    };
  }, [desktopAvailable]);

  async function handleCheckedChange(nextEnabled: boolean) {
    if (!desktopAvailable) return;
    setSaving(true);
    setError(false);
    try {
      const saved = await invoke<boolean>("set_close_to_tray_enabled", {
        enabled: nextEnabled,
      });
      setEnabled(saved);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Đóng cửa sổ</CardTitle>
        <CardDescription>
          Mặc định, đóng cửa sổ sẽ thoát ứng dụng sau khi dọn worker. Chỉ ẩn vào
          khay khi bạn bật lựa chọn này.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="close-to-tray">
            Ẩn ứng dụng vào khay khi đóng cửa sổ
          </Label>
          <Switch
            checked={enabled}
            disabled={!desktopAvailable || saving}
            id="close-to-tray"
            onCheckedChange={(checked) => void handleCheckedChange(checked)}
          />
        </div>
        <p className="text-sm text-muted-foreground">
          Tùy chọn chỉ có hiệu lực trong phiên hiện tại và mặc định tắt sau khi
          mở lại ứng dụng.
        </p>
        {!desktopAvailable ? (
          <p className="text-sm text-muted-foreground">
            Lựa chọn này chỉ dùng được trong ứng dụng máy tính.
          </p>
        ) : null}
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            Không thể cập nhật lựa chọn đóng cửa sổ.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
