import { AlertTriangle, Trash2, X } from "lucide-react";
import type { LakeEntity } from "@/lib/water-data";

export function ClearLakeModal({
  lake,
  isOpen,
  onClose,
  onConfirm,
}: {
  lake: LakeEntity | null;
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (lakeId: string) => void;
}) {
  if (!isOpen || !lake) return null;

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-xl border border-destructive/30 bg-background p-6 shadow-2xl animate-in fade-in zoom-in-95">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertTriangle className="size-5" />
            </div>
            <div>
              <h3 className="font-display text-lg font-bold text-foreground">Delete Lake?</h3>
              <p className="text-xs text-muted-foreground">Permanent deletion of registered water body</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="my-5 rounded-lg border border-border/80 bg-secondary/30 p-4 text-xs leading-relaxed text-muted-foreground">
          This will permanently delete <strong className="text-foreground">{lake.name}</strong> from the
          observatory database, including:
          <ul className="mt-2 list-disc space-y-1 pl-4">
            <li>Lake perimeter & shoreline boundary definition</li>
            <li>All generated uniform survey grid sectors ({lake.grids?.length ?? "all"} cells)</li>
            <li>All underlying 8-channel IoT grid sensor telemetry</li>
            <li>Lake-level derived environmental health computations</li>
          </ul>
        </div>

        <div className="flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-4 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm(lake.id);
              onClose();
            }}
            className="flex items-center gap-1.5 rounded-lg bg-destructive px-4 py-2 text-xs font-semibold text-destructive-foreground shadow-sm transition-opacity hover:opacity-90"
          >
            <Trash2 className="size-3.5" />
            Delete Lake
          </button>
        </div>
      </div>
    </div>
  );
}
