import { Check, Globe, RefreshCw, Server, Wifi, X } from "lucide-react";
import { useState } from "react";
import { getPiEndpoint, savePiEndpoint } from "@/lib/robot-telemetry-service";
import { useKeyboardArrowNav } from "@/lib/keyboard-nav";

export function PiSettingsModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  const containerRef = useKeyboardArrowNav<HTMLDivElement>(isOpen, onClose);
  const [url, setUrl] = useState(getPiEndpoint());
  const [testStatus, setTestStatus] = useState<"idle" | "testing" | "success" | "failed">("idle");
  const [testMsg, setTestMsg] = useState("");

  if (!isOpen) return null;

  async function handleTest() {
    setTestStatus("testing");
    setTestMsg("Connecting to Raspberry Pi...");

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);

      const res = await fetch(url.trim(), { method: "GET", signal: controller.signal });
      clearTimeout(timeout);

      if (res.ok) {
        setTestStatus("success");
        setTestMsg("Connected successfully! Live telemetry feed online.");
      } else {
        setTestStatus("failed");
        setTestMsg(`Connected, but server returned HTTP ${res.status}`);
      }
    } catch (err: any) {
      setTestStatus("failed");
      setTestMsg(
        err.name === "AbortError"
          ? "Connection timed out. Check IP and network connection."
          : "Could not reach Raspberry Pi. Check if python bridge is running on port 5000.",
      );
    }
  }

  function handleSave() {
    savePiEndpoint(url.trim());
    onClose();
  }

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div
        ref={containerRef}
        className="w-full max-w-md rounded-2xl border border-border/80 bg-background/95 p-6 shadow-2xl backdrop-blur-xl animate-in fade-in zoom-in-95"
      >
        <div className="flex items-center justify-between border-b border-border/60 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Server className="size-5" />
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-foreground">
                Raspberry Pi Gateway Settings
              </h3>
              <p className="text-[11px] text-muted-foreground">
                Configure HTTP JSON telemetry bridge
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3.5">
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Raspberry Pi Telemetry URL
            </label>
            <div className="mt-1 flex items-center gap-2">
              <div className="relative flex-1">
                <input
                  type="text"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="http://192.168.1.100:5000/telemetry"
                  className="w-full rounded-lg border border-border bg-secondary/30 px-3 py-2 font-mono text-xs text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary/30"
                />
              </div>
              <button
                type="button"
                onClick={handleTest}
                disabled={testStatus === "testing"}
                className="flex items-center gap-1 rounded-lg border border-border bg-secondary/50 px-3 py-2 text-xs font-semibold text-foreground hover:bg-secondary disabled:opacity-50 transition-colors"
              >
                {testStatus === "testing" ? (
                  <RefreshCw className="size-3.5 animate-spin" />
                ) : (
                  <Wifi className="size-3.5" />
                )}
                <span>Test</span>
              </button>
            </div>
            <p className="mt-1 text-[10.5px] text-muted-foreground">
              Tip: Run <code className="rounded bg-secondary px-1 py-0.5 font-mono text-[10px] text-primary">python raspberry_pi_bridge.py</code> on your Pi.
            </p>
          </div>

          {testMsg && (
            <div
              className={`rounded-lg border p-2.5 text-xs font-medium ${
                testStatus === "success"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
                  : testStatus === "failed"
                    ? "border-amber-500/30 bg-amber-500/10 text-amber-500"
                    : "border-border bg-secondary/30 text-muted-foreground"
              }`}
            >
              {testMsg}
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2.5 border-t border-border/60 pt-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm hover:opacity-90 transition-opacity"
          >
            <Check className="size-3.5" />
            <span>Save Settings</span>
          </button>
        </div>
      </div>
    </div>
  );
}
