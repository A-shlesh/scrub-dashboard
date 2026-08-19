import { Moon, Sun, Globe } from "lucide-react";

export const BASEMAPS: { id: string; label: string; icon: typeof Moon }[] = [
  { id: "mapbox://styles/mapbox/dark-v11", label: "Dark", icon: Moon },
  { id: "mapbox://styles/mapbox/light-v11", label: "Light", icon: Sun },
  { id: "mapbox://styles/mapbox/satellite-streets-v12", label: "Satellite", icon: Globe },
];

export function MapHud({
  styleId,
  onStyle,
}: {
  styleId: string;
  onStyle: (id: string) => void;
}) {
  return (
    <div className="flex items-center gap-1 rounded-lg border border-border/80 bg-background/90 p-1 shadow-md backdrop-blur-md">
      {BASEMAPS.map((b) => {
        const Icon = b.icon;
        const active = styleId === b.id;
        return (
          <button
            key={b.id}
            onClick={() => onStyle(b.id)}
            className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-all ${
              active
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            }`}
            title={`Switch to ${b.label} basemap`}
          >
            <Icon className="size-3.5" />
            <span>{b.label}</span>
          </button>
        );
      })}
    </div>
  );
}
