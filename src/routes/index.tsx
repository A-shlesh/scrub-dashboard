import { createFileRoute, Link } from "@tanstack/react-router";
import { ClientOnly } from "@tanstack/react-router";
import { Suspense, lazy, useCallback, useMemo, useRef, useState, useEffect } from "react";
import * as turf from "@turf/turf";
import { AnalyticsPanel } from "@/components/live/analytics-panel";
import { AnomalyFeed } from "@/components/live/anomaly-feed";
import { ClearLakeModal } from "@/components/live/clear-lake-modal";
import { DetailPanel } from "@/components/live/detail-panel";
import { LakeSearchBar } from "@/components/live/filter-bar";
import { LiveStreamHud } from "@/components/live/live-stream-hud";
import { LiveTelemetryModal } from "@/components/live/live-telemetry-modal";
import { PiSettingsModal } from "@/components/live/pi-settings-modal";
import { BASEMAPS, MapHud } from "@/components/live/map-hud";
import type { MapHandle } from "@/components/live/live-map";
import {
  fetchLiveHardwareTelemetry,
  type HardwareTelemetryPacket,
} from "@/lib/robot-telemetry-service";
import {
  ANOMALIES,
  strHash,
  type GridSensorData,
  type LakeEntity,
} from "@/lib/water-data";
import {
  Activity,
  AlertCircle,
  ChevronDown,
  Crosshair,
  Layers,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Settings,
  Square,
  Trash2,
  Waves,
  X,
} from "lucide-react";

const LiveMap = lazy(() => import("@/components/live/live-map"));

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "SCRUB — Basin Observatory & Water Quality Intelligence" },
      {
        name: "description",
        content:
          "Professional environmental water quality intelligence platform for Bengaluru's lakes: uniform grid generation, 8-channel IoT telemetry (MQ-135, Turbidity, pH, TDS, DHT, GPS, Compass), and dynamic lake-level aggregations.",
      },
    ],
  }),
  component: BasinObservatory,
});

function BasinObservatory() {
  const [lakes, setLakes] = useState<LakeEntity[]>(() => {
    try {
      const saved = localStorage.getItem("scrub_registered_lakes_v2");
      if (saved) {
        return JSON.parse(saved);
      }
    } catch {
      /* fallback */
    }
    return [];
  });

  const [selectedLakeId, setSelectedLakeId] = useState<string | null>(null);
  const [selectedGrid, setSelectedGrid] = useState<GridSensorData | null>(null);
  const [styleId, setStyleId] = useState(BASEMAPS[0]!.id);
  const [isDetectingWater, setIsDetectingWater] = useState(false);
  const [isEditingBoundary, setIsEditingBoundary] = useState(false);
  const [clearModalLake, setClearModalLake] = useState<LakeEntity | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);

  // Real-Time 0.5Hz Streaming States (2-second lag)
  const [isStreaming, setIsStreaming] = useState(false);
  const [isFetchingTelemetry, setIsFetchingTelemetry] = useState(false);
  const [latestPacket, setLatestPacket] = useState<HardwareTelemetryPacket | null>(null);
  const [lockedGps, setLockedGps] = useState<{ lat: number; lng: number; compass: number } | null>(null);
  const [streamPacketCount, setStreamPacketCount] = useState(0);
  const [isTelemetryModalOpen, setIsTelemetryModalOpen] = useState(false);
  const [isPiSettingsOpen, setIsPiSettingsOpen] = useState(false);
  const [robotLocation, setRobotLocation] = useState<{
    lat: number;
    lng: number;
    compass: number;
  } | null>(null);

  const [showStreamHud, setShowStreamHud] = useState(false);
  const sessionRunIndexRef = useRef(0);
  const streamIntervalRef = useRef<NodeJS.Timeout | null>(null);

  // Top navigation popover dropdown states
  const [showAnalyticsDropdown, setShowAnalyticsDropdown] = useState(false);
  const [showThreatsDropdown, setShowThreatsDropdown] = useState(false);

  const analyticsDropdownRef = useRef<HTMLDivElement | null>(null);
  const threatsDropdownRef = useRef<HTMLDivElement | null>(null);
  const mapHandle = useRef<MapHandle | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem("scrub_registered_lakes_v2", JSON.stringify(lakes));
    } catch {
      /* noop */
    }
  }, [lakes]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        analyticsDropdownRef.current &&
        !analyticsDropdownRef.current.contains(e.target as Node)
      ) {
        setShowAnalyticsDropdown(false);
      }
      if (
        threatsDropdownRef.current &&
        !threatsDropdownRef.current.contains(e.target as Node)
      ) {
        setShowThreatsDropdown(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const selectedLake = useMemo(() => {
    return lakes.find((l) => l.id === selectedLakeId) ?? null;
  }, [lakes, selectedLakeId]);

  const handleSelectLake = useCallback((lake: LakeEntity | null) => {
    if (lake) {
      setSelectedLakeId(lake.id);
      setSelectedGrid(null);
      mapHandle.current?.flyTo(lake.lng, lake.lat, 15.2);
    } else {
      setSelectedLakeId(null);
      setSelectedGrid(null);
    }
  }, []);

  const handleSelectGrid = useCallback((grid: GridSensorData | null) => {
    setSelectedGrid(grid);
  }, []);

  // When a real water body is clicked on the map
  const handleWaterDetected = useCallback(
    ({
      name,
      zone,
      lng,
      lat,
      areaHa,
      boundary,
    }: {
      name: string;
      zone: string;
      lng: number;
      lat: number;
      areaHa: number;
      boundary: [number, number][];
    }) => {
      const id = `lake-${strHash(name + Date.now())}`;
      const newLake: LakeEntity = {
        id,
        name,
        zone: zone || "South",
        lat,
        lng,
        areaHa,
        coveragePct: 0,
        startPoint: [+(lng - 0.0015).toFixed(6), +(lat - 0.0015).toFixed(6)],
        boundaryLocked: false,
        boundary,
        lastDeployment: new Date().toISOString(),
        robotUnit: `SCRUB-R${Math.floor(100 + Math.random() * 900)}`,
      };

      setLakes((prev) => [newLake, ...prev]);
      setSelectedLakeId(newLake.id);
      setSelectedGrid(null);
      setIsDetectingWater(false);
      setIsEditingBoundary(true);
    },
    [],
  );

  const handleSaveCustomBoundary = useCallback(
    (
      lakeId: string,
      boundaryPoints: [number, number][],
      name?: string,
      zone?: string,
    ) => {
      setLakes((prev) =>
        prev.map((l) => {
          if (l.id === lakeId) {
            return {
              ...l,
              name: name || l.name,
              zone: zone || l.zone,
              boundary: boundaryPoints,
              boundaryLocked: true, // PERMANENTLY LOCKED
            };
          }
          return l;
        }),
      );
      setIsEditingBoundary(false);
    },
    [],
  );

  const handleClearLake = useCallback(
    (lakeId: string) => {
      setLakes((prev) => prev.filter((l) => l.id !== lakeId));
      if (selectedLakeId === lakeId) {
        setSelectedLakeId(null);
        setSelectedGrid(null);
      }
    },
    [selectedLakeId],
  );

  /**
   * 0.5 Hz (2-second lag) Polling Tick
   * Keeps GPS static at locked location and updates sensor readings continuously
   */
  const pollTelemetryTick = useCallback(
    async (currentLockedGps: { lat: number; lng: number; compass: number }) => {
      try {
        const packet = await fetchLiveHardwareTelemetry([
          currentLockedGps.lat,
          currentLockedGps.lng,
        ]);

        // Keep GPS static at the locked point
        packet.gps.lat = currentLockedGps.lat;
        packet.gps.lng = currentLockedGps.lng;
        packet.compass = currentLockedGps.compass;

        // Triangulate inside lakes
        const robotPoint = turf.point([currentLockedGps.lng, currentLockedGps.lat]);
        let matchedLake: LakeEntity | null = null;
        let matchedGridCell: GridSensorData | null = null;

        for (const lake of lakes) {
          if (lake.boundary && lake.boundary.length >= 3) {
            try {
              const poly = turf.polygon([[...lake.boundary, lake.boundary[0]!]]);
              if (turf.booleanPointInPolygon(robotPoint, poly)) {
                matchedLake = lake;
                break;
              }
            } catch {
              /* noop */
            }
          }
        }

        if (matchedLake && matchedLake.grids && matchedLake.grids.length > 0) {
          let bestDist = Infinity;
          for (const g of matchedLake.grids) {
            const d =
              (g.gps[0] - currentLockedGps.lat) ** 2 + (g.gps[1] - currentLockedGps.lng) ** 2;
            if (d < bestDist) {
              bestDist = d;
              matchedGridCell = g;
            }
          }

          if (matchedGridCell) {
            packet.matchedGridCode = matchedGridCell.code;
            packet.matchedLakeName = matchedLake.name;

            // Automatically update grid cell values in real-time
            setLakes((prev) =>
              prev.map((l) => {
                if (l.id === matchedLake!.id && l.grids) {
                  const updated = l.grids.map((grid) => {
                    if (grid.code === matchedGridCell!.code) {
                      return {
                        ...grid,
                        state: "cleaned" as const,
                        tds: packet.sensors.tds,
                        turbidity: packet.sensors.turbidity,
                        ph: packet.sensors.ph,
                        dhtTemp: packet.sensors.air_temperature,
                        dhtHumidity: packet.sensors.humidity,
                      };
                    }
                    return grid;
                  });
                  return { ...l, grids: updated };
                }
                return l;
              }),
            );
          }
        }

        setLatestPacket(packet);
        setStreamPacketCount((c) => c + 1);
      } catch (err) {
        console.error("[scrub] stream poll error", err);
      }
    },
    [lakes],
  );

  /**
   * STOP STREAM BUTTON:
   * Permanently stops the 0.5Hz polling loop for this session
   */
  const handleStopStream = useCallback(() => {
    setIsStreaming(false);
    if (streamIntervalRef.current) {
      clearInterval(streamIntervalRef.current);
      streamIntervalRef.current = null;
    }
  }, []);

  /**
   * START STREAM BUTTON:
   * Captures fresh, new GPS coordinates, locks position statically, and streams sensors every 2s (0.5 Hz)
   */
  const handleStartStream = useCallback(async () => {
    setIsFetchingTelemetry(true);
    try {
      sessionRunIndexRef.current += 1;
      const currentRun = sessionRunIndexRef.current;

      const fallbackCenter: [number, number] = selectedLake
        ? [selectedLake.lat, selectedLake.lng]
        : [13.0827, 80.2707];

      // 1. Capture brand-new GPS coordinates for this run
      const initialPacket = await fetchLiveHardwareTelemetry(fallbackCenter, currentRun);
      const initialGps = {
        lat: initialPacket.gps.lat,
        lng: initialPacket.gps.lng,
        compass: initialPacket.compass,
      };

      setLockedGps(initialGps);
      setRobotLocation(initialGps);
      mapHandle.current?.flyTo(initialGps.lng, initialGps.lat, 16.0);

      setLatestPacket(initialPacket);
      setStreamPacketCount(1);
      setShowStreamHud(true);
      setIsStreaming(true);

      // 2. Start 0.5 Hz (2000 ms) stream interval
      if (streamIntervalRef.current) {
        clearInterval(streamIntervalRef.current);
      }

      streamIntervalRef.current = setInterval(() => {
        pollTelemetryTick(initialGps);
      }, 2000); // 2 seconds lag / 0.5 Hz frequency
    } catch (err) {
      console.error("[scrub] start stream error", err);
    } finally {
      setIsFetchingTelemetry(false);
    }
  }, [selectedLake, pollTelemetryTick]);

  // Clean up interval timer on unmount
  useEffect(() => {
    return () => {
      if (streamIntervalRef.current) {
        clearInterval(streamIntervalRef.current);
      }
    };
  }, []);

  // Apply custom/pasted JSON packet
  const handleApplyManualJson = useCallback(
    (packet: HardwareTelemetryPacket) => {
      setLatestPacket(packet);
      const initialGps = {
        lat: packet.gps.lat,
        lng: packet.gps.lng,
        compass: packet.compass,
      };
      setLockedGps(initialGps);
      setRobotLocation(initialGps);
      mapHandle.current?.flyTo(packet.gps.lng, packet.gps.lat, 16.0);

      const robotPoint = turf.point([packet.gps.lng, packet.gps.lat]);
      let matchedLake: LakeEntity | null = null;
      let matchedGridCell: GridSensorData | null = null;

      for (const lake of lakes) {
        if (lake.boundary && lake.boundary.length >= 3) {
          try {
            const poly = turf.polygon([[...lake.boundary, lake.boundary[0]!]]);
            if (turf.booleanPointInPolygon(robotPoint, poly)) {
              matchedLake = lake;
              break;
            }
          } catch {
            /* noop */
          }
        }
      }

      if (matchedLake && matchedLake.grids && matchedLake.grids.length > 0) {
        let bestDist = Infinity;
        for (const g of matchedLake.grids) {
          const d = (g.gps[0] - packet.gps.lat) ** 2 + (g.gps[1] - packet.gps.lng) ** 2;
          if (d < bestDist) {
            bestDist = d;
            matchedGridCell = g;
          }
        }

        if (matchedGridCell) {
          packet.matchedGridCode = matchedGridCell.code;
          packet.matchedLakeName = matchedLake.name;
          setSelectedLakeId(matchedLake.id);
          setSelectedGrid(matchedGridCell);
        }
      }
    },
    [lakes],
  );

  return (
    <div className="dark relative flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      {/* ================= TOP NAVIGATION BAR ================= */}
      <header className="z-[500] flex h-14 shrink-0 items-center justify-between border-b border-border/80 bg-background/95 px-4 shadow-sm backdrop-blur-md">
        {/* Left Branding */}
        <div className="flex items-center gap-3">
          <div className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-md">
            <Waves className="size-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-display text-sm font-bold tracking-tight text-foreground">
                SCRUB
              </span>
              <span className="rounded bg-primary/10 px-1.5 py-0.2 text-[9px] font-bold uppercase tracking-wider text-primary">
                Observatory
              </span>
            </div>
            <div className="text-[10px] text-muted-foreground hidden sm:block">
              Bengaluru Water Quality & Environmental Intelligence
            </div>
          </div>
        </div>

        {/* Center / Right Controls & Dropdown Triggers */}
        <div className="flex items-center gap-2">
          {/* Registered Lakes Search */}
          <LakeSearchBar
            lakes={lakes}
            selectedLake={selectedLake}
            onSelectLake={handleSelectLake}
          />

          {/* Quick Add Lake Trigger */}
          <button
            onClick={() => setIsDetectingWater((prev) => !prev)}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold shadow-sm transition-all ${
              isDetectingWater
                ? "border-cyan-400 bg-cyan-500 text-black font-bold animate-pulse"
                : "border-primary/40 bg-primary/10 text-primary hover:bg-primary hover:text-primary-foreground"
            }`}
            title="Click on any lake on the map to detect boundary"
          >
            {isDetectingWater ? <Crosshair className="size-3.5" /> : <Plus className="size-3.5" />}
            <span className="hidden sm:inline">
              {isDetectingWater ? "Click on Lake..." : "Add Lake"}
            </span>
          </button>

          {/* ================= START / STOP STREAM BUTTON (0.5 Hz · 2s Lag) ================= */}
          <div className="flex items-center rounded-lg border border-border/80 bg-background/90 p-0.5 shadow-sm">
            {!isStreaming ? (
              <button
                onClick={handleStartStream}
                disabled={isFetchingTelemetry}
                className="flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-bold text-black transition-all hover:bg-emerald-400 disabled:opacity-60 shadow-sm"
                title="Lock GPS and start real-time 0.5Hz (2-second lag) sensor streaming"
              >
                {isFetchingTelemetry ? (
                  <RefreshCw className="size-3.5 animate-spin" />
                ) : (
                  <Play className="size-3.5 fill-current" />
                )}
                <span>{isFetchingTelemetry ? "Locking GPS..." : "Start Stream"}</span>
              </button>
            ) : (
              <button
                onClick={handleStopStream}
                className="flex items-center gap-1.5 rounded-md bg-destructive px-3 py-1.5 text-xs font-bold text-destructive-foreground transition-all hover:opacity-90 shadow-sm animate-pulse"
                title="Stop real-time sensor streaming"
              >
                <Square className="size-3.5 fill-current" />
                <span>Stop Stream</span>
              </button>
            )}

            <button
              onClick={() => setIsPiSettingsOpen(true)}
              className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors ml-0.5"
              title="Raspberry Pi IP / URL Configuration"
            >
              <Settings className="size-3.5" />
            </button>
          </div>

          {/* 1. Reclamation Analytics Dropdown Trigger */}
          <div ref={analyticsDropdownRef} className="relative">
            <button
              onClick={() => {
                setShowAnalyticsDropdown((prev) => !prev);
                setShowThreatsDropdown(false);
              }}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold shadow-sm transition-all ${
                showAnalyticsDropdown
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border/80 bg-background/90 text-foreground hover:bg-accent"
              }`}
              title="Toggle Reclamation Analytics"
            >
              <Activity className="size-3.5" />
              <span className="hidden md:inline">Analytics</span>
              <ChevronDown className={`size-3 transition-transform ${showAnalyticsDropdown ? "rotate-180" : ""}`} />
            </button>

            {/* Analytics Popover Dropdown */}
            {showAnalyticsDropdown && (
              <div className="absolute right-0 top-full z-[800] mt-2 w-[340px] max-w-[90vw] animate-in fade-in zoom-in-95 duration-150">
                <AnalyticsPanel lakes={lakes} selectedLake={selectedLake} />
              </div>
            )}
          </div>

          {/* 2. Threat & Anomaly Feed Dropdown Trigger */}
          <div ref={threatsDropdownRef} className="relative">
            <button
              onClick={() => {
                setShowThreatsDropdown((prev) => !prev);
                setShowAnalyticsDropdown(false);
              }}
              className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold shadow-sm transition-all ${
                showThreatsDropdown
                  ? "border-amber-500 bg-amber-500 text-black font-bold"
                  : "border-border/80 bg-background/90 text-foreground hover:bg-accent"
              }`}
              title="Toggle Threat & Anomaly Feed"
            >
              <span className="relative flex size-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full size-2 bg-red-500"></span>
              </span>
              <AlertCircle className="size-3.5" />
              <span className="hidden md:inline">Threats</span>
              <ChevronDown className={`size-3 transition-transform ${showThreatsDropdown ? "rotate-180" : ""}`} />
            </button>

            {/* Threats Popover Dropdown */}
            {showThreatsDropdown && (
              <div className="absolute right-0 top-full z-[800] mt-2 w-[380px] max-w-[90vw] animate-in fade-in zoom-in-95 duration-150">
                <AnomalyFeed
                  lakes={lakes}
                  onSelectLake={(lake) => {
                    handleSelectLake(lake);
                    setShowThreatsDropdown(false);
                  }}
                />
              </div>
            )}
          </div>

          {/* Basemap Switcher (Dark / Light / Satellite) */}
          <MapHud styleId={styleId} onStyle={setStyleId} />

          {/* Mission Ops Link */}
          <Link
            to="/ops"
            className="hidden sm:flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary transition-all hover:bg-primary hover:text-primary-foreground"
          >
            <span>Mission Ops</span>
            <span>→</span>
          </Link>
        </div>
      </header>

      {/* ================= MAIN WORKSPACE ================= */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* Left Floating Lake Catalog Drawer */}
        <div
          className={`absolute left-4 top-4 z-[400] flex max-h-[calc(100vh-5rem)] w-[260px] flex-col overflow-hidden rounded-xl border border-border/80 bg-background/90 shadow-2xl backdrop-blur-xl transition-all duration-300 ${
            isSidebarOpen ? "translate-x-0" : "-translate-x-[calc(100%+1.5rem)]"
          }`}
        >
          <div className="flex items-center justify-between border-b border-border/70 p-3 bg-secondary/30">
            <div className="flex items-center gap-1.5 text-xs font-bold text-foreground">
              <Layers className="size-3.5 text-primary" />
              <span>Registered Lakes ({lakes.length})</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setIsDetectingWater(true)}
                className="rounded p-1 text-primary hover:bg-primary/10"
                title="Add new water body from map"
              >
                <Plus className="size-3.5" />
              </button>
              <button
                onClick={() => setIsSidebarOpen(false)}
                className="text-[10px] text-muted-foreground hover:text-foreground pl-1"
              >
                Hide
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-1">
            {lakes.length === 0 ? (
              <div className="p-4 text-center text-xs text-muted-foreground leading-relaxed">
                No lakes registered yet.
                <button
                  onClick={() => setIsDetectingWater(true)}
                  className="mt-2 block w-full rounded-md border border-dashed border-primary/50 py-2 font-medium text-primary hover:bg-primary/10"
                >
                  + Click on a lake to add
                </button>
              </div>
            ) : (
              lakes.map((l) => {
                const active = selectedLakeId === l.id;
                return (
                  <div
                    key={l.id}
                    className={`group flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition-all ${
                      active
                        ? "bg-primary text-primary-foreground font-semibold shadow-sm"
                        : "text-foreground hover:bg-accent/50"
                    }`}
                  >
                    <button
                      onClick={() => handleSelectLake(l)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate font-medium">{l.name}</div>
                      <div
                        className={`text-[10px] ${
                          active ? "text-primary-foreground/80" : "text-muted-foreground"
                        }`}
                      >
                        {l.areaHa} ha · {l.boundaryLocked ? "🔒 Locked" : "✏️ Draft"}
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5 ml-1.5 shrink-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setClearModalLake(l);
                        }}
                        className={`rounded p-1 transition-colors ${
                          active
                            ? "text-primary-foreground/70 hover:bg-black/20 hover:text-white"
                            : "text-muted-foreground opacity-70 group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive"
                        }`}
                        title={`Delete ${l.name}`}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                      <span
                        className={`size-2 rounded-full ${
                          active ? "bg-white" : "bg-emerald-500"
                        }`}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Toggle button when left drawer is closed */}
        {!isSidebarOpen && (
          <button
            onClick={() => setIsSidebarOpen(true)}
            className="absolute left-4 top-4 z-[400] flex items-center gap-1.5 rounded-lg border border-border/80 bg-background/90 px-3 py-1.5 text-xs font-semibold shadow-md backdrop-blur-md hover:bg-accent"
          >
            <Layers className="size-3.5 text-primary" />
            <span>Water Bodies ({lakes.length})</span>
          </button>
        )}

        {/* Center Map Workspace */}
        <main className="relative flex-1">
          <ClientOnly fallback={<div className="grid h-full place-items-center font-mono text-xs text-muted-foreground">INITIALISING OBSERVATORY MAP…</div>}>
            <Suspense fallback={<div className="grid h-full place-items-center font-mono text-xs text-muted-foreground">INITIALISING OBSERVATORY MAP…</div>}>
              <LiveMap
                lakes={lakes}
                selectedLake={selectedLake}
                selectedGridId={selectedGrid?.id ?? null}
                robotLocation={robotLocation}
                onSelectLake={handleSelectLake}
                onSelectGrid={handleSelectGrid}
                registerHandle={(h) => (mapHandle.current = h)}
                styleId={styleId}
                isDetectingWater={isDetectingWater}
                isEditingBoundary={isEditingBoundary}
                onWaterDetected={handleWaterDetected}
                onSaveCustomBoundary={handleSaveCustomBoundary}
                onCancelEditBoundary={() => {
                  setIsEditingBoundary(false);
                  setIsDetectingWater(false);
                }}
              />
            </Suspense>
          </ClientOnly>

          {/* Floating Live Stream HUD (Real-time 0.5Hz sensor stream) */}
          {(isStreaming || (showStreamHud && latestPacket)) && (
            <div className="absolute top-4 right-4 z-[400] w-[420px] max-w-[calc(100vw-2rem)]">
              <LiveStreamHud
                isStreaming={isStreaming}
                packet={latestPacket}
                lockedGps={lockedGps}
                packetCount={streamPacketCount}
                onStart={handleStartStream}
                onStop={handleStopStream}
                onClose={() => setShowStreamHud(false)}
              />
            </div>
          )}

          {/* Prompt banner when Detect Mode is active */}
          {isDetectingWater && (
            <div className="absolute top-4 left-1/2 z-[700] -translate-x-1/2 rounded-full border border-cyan-400/50 bg-background/95 px-4 py-2 text-xs font-semibold text-cyan-400 shadow-2xl backdrop-blur-md animate-pulse">
              🎯 Click directly over any real lake or water body on the map to extract its boundary!
            </div>
          )}

          {/* Floating Empty Selection Helper */}
          {!selectedLake && !isDetectingWater && !isEditingBoundary && !isStreaming && !latestPacket && (
            <div className="pointer-events-none absolute bottom-6 left-1/2 z-[300] -translate-x-1/2 rounded-full border border-border/80 bg-background/90 px-4 py-2 text-xs font-medium text-muted-foreground shadow-lg backdrop-blur-md">
              💡 Click &quot;Start Stream&quot; to lock machine GPS and stream real-time sensor data at 0.5 Hz
            </div>
          )}

          {/* Right Detail Panel (Conditional) */}
          <DetailPanel
            lake={selectedLake}
            selectedGrid={selectedGrid}
            onBackToLake={() => setSelectedGrid(null)}
            onClose={() => handleSelectLake(null)}
            onStartEditBoundary={() => {
              if (selectedLake && !selectedLake.boundaryLocked) {
                setIsEditingBoundary(true);
              }
            }}
            onOpenClearModal={() => setClearModalLake(selectedLake)}
          />
        </main>
      </div>

      {/* Live In-Situ Telemetry Modal */}
      <LiveTelemetryModal
        packet={latestPacket}
        isOpen={isTelemetryModalOpen}
        onClose={() => setIsTelemetryModalOpen(false)}
        onApplyManualJson={handleApplyManualJson}
      />

      {/* Raspberry Pi Connection Settings Modal */}
      <PiSettingsModal
        isOpen={isPiSettingsOpen}
        onClose={() => setIsPiSettingsOpen(false)}
      />

      {/* Destructive Clear Lake Confirmation Modal */}
      <ClearLakeModal
        lake={clearModalLake}
        isOpen={!!clearModalLake}
        onClose={() => setClearModalLake(null)}
        onConfirm={handleClearLake}
      />
    </div>
  );
}
