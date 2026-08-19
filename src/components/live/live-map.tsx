import { useEffect, useRef, useState } from "react";
import mapboxgl from "mapbox-gl";
import * as turf from "@turf/turf";
import "mapbox-gl/dist/mapbox-gl.css";
import {
  CELL_COLOR,
  clamp,
  generateCellSensorData,
  strHash,
  ZONES,
  type GridSensorData,
  type LakeEntity,
} from "@/lib/water-data";


export type MapHandle = {
  flyTo: (lng: number, lat: number, zoom?: number) => void;
};



type GridResult = {
  boundary: GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
  cells: GridSensorData[];
};

export default function LiveMap({
  lakes,
  selectedLake,
  selectedGridId,
  robotLocation,
  onSelectLake,
  onSelectGrid,
  registerHandle,
  styleId,
  isDetectingWater,
  isEditingBoundary,
  onWaterDetected,
  onSaveCustomBoundary,
  onCancelEditBoundary,
}: {
  lakes: LakeEntity[];
  selectedLake: LakeEntity | null;
  selectedGridId: string | null;
  robotLocation?: { lat: number; lng: number; compass: number; name?: string } | null;
  onSelectLake: (lake: LakeEntity | null) => void;
  onSelectGrid: (grid: GridSensorData | null) => void;
  registerHandle: (handle: MapHandle | null) => void;
  styleId: string;
  isDetectingWater: boolean;
  isEditingBoundary: boolean;
  onWaterDetected: (detected: {
    name: string;
    zone: string;
    lng: number;
    lat: number;
    areaHa: number;
    boundary: [number, number][];
  }) => void;
  onSaveCustomBoundary: (
    lakeId: string,
    boundaryPoints: [number, number][],
    name: string,
    zone: string,
  ) => void;
  onCancelEditBoundary: () => void;
}) {
  const container = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const lakeMarkers = useRef<Record<string, mapboxgl.Marker>>({});
  const robotMarker = useRef<mapboxgl.Marker | null>(null);
  const gridCache = useRef<Record<string, GridResult>>({});
  const activeLakeGrids = useRef<Set<string>>(new Set());

  // Boundary editing state & editable name/zone
  const [editVertices, setEditVertices] = useState<[number, number][]>([]);
  const [editName, setEditName] = useState("");
  const [editZone, setEditZone] = useState("South");
  const vertexMarkers = useRef<mapboxgl.Marker[]>([]);
  const [detectionNotice, setDetectionNotice] = useState<string | null>(null);

  const selectedLakeRef = useRef(selectedLake);
  const selectedGridRef = useRef(selectedGridId);
  const isDetectingRef = useRef(isDetectingWater);
  const isEditingRef = useRef(isEditingBoundary);
  const lakesRef = useRef(lakes);

  selectedLakeRef.current = selectedLake;
  selectedGridRef.current = selectedGridId;
  isDetectingRef.current = isDetectingWater;
  isEditingRef.current = isEditingBoundary;
  lakesRef.current = lakes;

  function getWaterLayerIds(map: mapboxgl.Map) {
    const layers = map.getStyle()?.layers ?? [];
    return layers
      .filter((l) => /water|ocean|river|lake|reservoir/i.test(l.id) && l.type === "fill")
      .map((l) => l.id);
  }

  function getWaterLabelLayerIds(map: mapboxgl.Map) {
    const layers = map.getStyle()?.layers ?? [];
    return layers
      .filter((l) => /water.*name|water.*label|natural.*label|poi/i.test(l.id))
      .map((l) => l.id);
  }

  // ---------------- Map Initialization ----------------
  useEffect(() => {
    if (!container.current || mapRef.current) return;
    mapboxgl.accessToken = TOKEN;
    const map = new mapboxgl.Map({
      container: container.current,
      style: styleId,
      center: [77.5600, 12.9350],
      zoom: 12.2,
      attributionControl: true,
    });
    mapRef.current = map;

    map.addControl(new mapboxgl.NavigationControl({ visualizePitch: true }), "bottom-right");
    map.addControl(new mapboxgl.ScaleControl({ maxWidth: 110, unit: "metric" }), "bottom-right");

    const ro = new ResizeObserver(() => map.resize());
    ro.observe(container.current);

    registerHandle({
      flyTo: (lng, lat, zoom = 15.2) => map.flyTo({ center: [lng, lat], zoom, duration: 1100 }),
    });

    map.on("load", () => {
      map.resize();
      initBoundaryDrawingSource(map);
    });

    // ---------------- Map Click Handler ----------------
    map.on("click", (e) => {
      // 1. If currently in boundary vertex editing mode, click adds a vertex
      if (isEditingRef.current) {
        setEditVertices((prev) => [...prev, [e.lngLat.lng, e.lngLat.lat]]);
        return;
      }

      // 2. If in Water Detection / Add Lake Mode
      if (isDetectingRef.current) {
        detectWaterBodyAtPoint(map, e.point, [e.lngLat.lng, e.lngLat.lat]);
        return;
      }

      // 3. Check if user clicked on any existing registered lake
      const clickedLake = findRegisteredLakeAtPoint(e.lngLat.lng, e.lngLat.lat);
      if (clickedLake) {
        onSelectLake(clickedLake);
        onSelectGrid(null);
        map.flyTo({ center: [clickedLake.lng, clickedLake.lat], zoom: 15.2, duration: 1000 });
        return;
      }

      // 4. Clicked directly on an unindexed water body on map
      const waterLayers = getWaterLayerIds(map);
      if (waterLayers.length > 0) {
        const features = map.queryRenderedFeatures(e.point, { layers: waterLayers });
        if (features && features.length > 0) {
          detectWaterBodyAtPoint(map, e.point, [e.lngLat.lng, e.lngLat.lat]);
          return;
        }
      }

      // Clicked on empty land
      onSelectLake(null);
      onSelectGrid(null);
    });

    return () => {
      ro.disconnect();
      registerHandle(null);
      map.remove();
      mapRef.current = null;
      lakeMarkers.current = {};
      gridCache.current = {};
      activeLakeGrids.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function findRegisteredLakeAtPoint(lng: number, lat: number): LakeEntity | null {
    const pt = turf.point([lng, lat]);
    for (const lake of lakesRef.current) {
      if (lake.boundary && lake.boundary.length >= 3) {
        try {
          const poly = turf.polygon([[...lake.boundary, lake.boundary[0]!]]);
          if (turf.booleanPointInPolygon(pt, poly)) return lake;
        } catch {
          /* noop */
        }
      }
      const d = Math.sqrt((lake.lng - lng) ** 2 + (lake.lat - lat) ** 2);
      if (d < 0.008) return lake;
    }
    return null;
  }

  /**
   * REAL WATER BODY DETECTION CENTERED STRICTLY AT CURSOR POINT
   */
  function detectWaterBodyAtPoint(map: mapboxgl.Map, point: mapboxgl.Point, lngLat: [number, number]) {
    const waterLayers = getWaterLayerIds(map);
    const clickPointGeo = turf.point(lngLat);

    // 1. First check feature directly under the cursor point
    const exactFeatures = map.queryRenderedFeatures(point, {
      layers: waterLayers.length ? waterLayers : undefined,
    });

    let matchedPolygon: GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon> | null = null;

    for (const f of exactFeatures) {
      if (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon") {
        try {
          if (turf.booleanPointInPolygon(clickPointGeo, f as never)) {
            matchedPolygon = f as GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
            break;
          }
        } catch {
          /* noop */
        }
      }
    }

    // 2. If not found directly, check a tight 40px radius around cursor
    if (!matchedPolygon) {
      const bbox: [mapboxgl.PointLike, mapboxgl.PointLike] = [
        [point.x - 40, point.y - 40],
        [point.x + 40, point.y + 40],
      ];
      const nearby = map.queryRenderedFeatures(bbox, {
        layers: waterLayers.length ? waterLayers : undefined,
      });

      for (const f of nearby) {
        if (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon") {
          try {
            if (turf.booleanPointInPolygon(clickPointGeo, f as never)) {
              matchedPolygon = f as GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>;
              break;
            }
          } catch {
            /* noop */
          }
        }
      }
    }

    // Extract OSM label name if available near cursor
    const labelLayers = getWaterLabelLayerIds(map);
    const labelFeatures = labelLayers.length
      ? map.queryRenderedFeatures(
          [
            [point.x - 80, point.y - 80],
            [point.x + 80, point.y + 80],
          ],
          { layers: labelLayers },
        )
      : [];

    const osmName =
      labelFeatures[0]?.properties?.name ||
      labelFeatures[0]?.properties?.name_en ||
      matchedPolygon?.properties?.name ||
      matchedPolygon?.properties?.name_en ||
      "";

    // 3. If real vector polygon directly under cursor was found
    if (matchedPolygon) {
      try {
        let coords: [number, number][] = [];
        if (matchedPolygon.geometry.type === "Polygon") {
          coords = matchedPolygon.geometry.coordinates[0] as [number, number][];
        } else if (matchedPolygon.geometry.type === "MultiPolygon") {
          // Find the sub-polygon containing clickPoint
          for (const polyCoords of matchedPolygon.geometry.coordinates) {
            const subPoly = turf.polygon(polyCoords as [number, number][][]);
            if (turf.booleanPointInPolygon(clickPointGeo, subPoly)) {
              coords = polyCoords[0] as [number, number][];
              break;
            }
          }
          if (!coords.length) {
            coords = matchedPolygon.geometry.coordinates[0]![0] as [number, number][];
          }
        }

        if (coords.length >= 3) {
          const simplified = turf.simplify(turf.polygon([coords]), {
            tolerance: 0.00006,
            highQuality: true,
          });
          const simplifiedCoords = (
            simplified.geometry.coordinates[0] as [number, number][]
          ).slice(0, -1);

          const areaHa = +(turf.area(matchedPolygon as never) / 10000).toFixed(1);

          onWaterDetected({
            name: osmName || `Lake @ ${lngLat[1].toFixed(4)}, ${lngLat[0].toFixed(4)}`,
            zone: "South",
            lng: lngLat[0],
            lat: lngLat[1],
            areaHa: Math.max(1, areaHa),
            boundary: simplifiedCoords,
          });

          map.flyTo({ center: [lngLat[0], lngLat[1]], zoom: 15.6, duration: 800 });
          return;
        }
      } catch (err) {
        console.warn("[scrub] parse error on matched polygon", err);
      }
    }

    // 4. Fallback: Place editable perimeter centered EXACTLY at cursor location
    const dLat = 0.0012;
    const dLng = 0.0016;
    const initialPerimeter: [number, number][] = [
      [lngLat[0], lngLat[1] + dLat],
      [lngLat[0] + dLng * 0.9, lngLat[1] + dLat * 0.5],
      [lngLat[0] + dLng * 0.9, lngLat[1] - dLat * 0.5],
      [lngLat[0], lngLat[1] - dLat],
      [lngLat[0] - dLng * 0.9, lngLat[1] - dLat * 0.5],
      [lngLat[0] - dLng * 0.9, lngLat[1] + dLat * 0.5],
    ];

    onWaterDetected({
      name: osmName || `Lake @ ${lngLat[1].toFixed(4)}, ${lngLat[0].toFixed(4)}`,
      zone: "South",
      lng: lngLat[0],
      lat: lngLat[1],
      areaHa: 10,
      boundary: initialPerimeter,
    });

    map.flyTo({ center: [lngLat[0], lngLat[1]], zoom: 15.6, duration: 800 });
  }

  // ---------------- Style Switching ----------------
  const initialStyle = useRef(styleId);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleId === initialStyle.current) return;
    initialStyle.current = styleId;
    cleanupAllGrids();
    gridCache.current = {};
    map.setStyle(styleId);
    map.once("style.load", () => {
      initBoundaryDrawingSource(map);
      if (selectedLakeRef.current) {
        renderLakeGrids(selectedLakeRef.current);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [styleId]);

  // ---------------- Lake Markers on Basemap ----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const ids = new Set(lakes.map((l) => l.id));
    Object.entries(lakeMarkers.current).forEach(([id, m]) => {
      if (!ids.has(id)) {
        m.remove();
        delete lakeMarkers.current[id];
      }
    });

    lakes.forEach((lake) => {
      if (lakeMarkers.current[lake.id]) return;

      const el = document.createElement("div");
      el.className =
        "flex size-5 items-center justify-center rounded-full border-2 border-white bg-primary text-white shadow-lg cursor-pointer transition-transform hover:scale-125";
      el.innerHTML = `<span class="size-2 rounded-full bg-white"></span>`;
      el.title = `${lake.name} — Click to inspect`;

      el.addEventListener("click", (e) => {
        e.stopPropagation();
        onSelectLake(lake);
        onSelectGrid(null);
        map.flyTo({ center: [lake.lng, lake.lat], zoom: 15.2, duration: 1000 });
      });

      lakeMarkers.current[lake.id] = new mapboxgl.Marker({ element: el, anchor: "center" })
        .setLngLat([lake.lng, lake.lat])
        .addTo(map);
    });
  }, [lakes, onSelectLake, onSelectGrid]);

  // ---------------- Selection & Grid Sync ----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (selectedLake) {
      renderLakeGrids(selectedLake);
      const m = lakeMarkers.current[selectedLake.id];
      if (m) m.getElement().style.display = "none";
    } else {
      cleanupAllGrids();
      Object.values(lakeMarkers.current).forEach((m) => {
        m.getElement().style.display = "";
      });
    }
  }, [selectedLake]);

  // ---------------- Live Robot Position Marker Sync ----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (robotLocation) {
      if (!robotMarker.current) {
        const el = document.createElement("div");
        el.className = "relative flex items-center justify-center cursor-pointer";
        el.title = `SCRUB Robot: ${robotLocation.lat.toFixed(5)}, ${robotLocation.lng.toFixed(5)} · ${robotLocation.compass}°`;
        el.innerHTML = `
          <div class="absolute size-9 rounded-full bg-cyan-400/30 animate-ping"></div>
          <div class="relative flex size-7 items-center justify-center rounded-full border-2 border-white bg-cyan-500 shadow-2xl text-white font-bold">
            <svg class="size-4 transition-transform duration-300" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.5" style="transform: rotate(${robotLocation.compass}deg);">
              <polygon points="12 2 19 21 12 17 5 21 12 2"></polygon>
            </svg>
          </div>
        `;
        robotMarker.current = new mapboxgl.Marker({ element: el, anchor: "center" })
          .setLngLat([robotLocation.lng, robotLocation.lat])
          .addTo(map);
      } else {
        robotMarker.current.setLngLat([robotLocation.lng, robotLocation.lat]);
        const svg = robotMarker.current.getElement().querySelector("svg");
        if (svg) svg.style.transform = `rotate(${robotLocation.compass}deg)`;
      }
    } else {
      if (robotMarker.current) {
        robotMarker.current.remove();
        robotMarker.current = null;
      }
    }
  }, [robotLocation]);

  // ---------------- Selected Grid Cell Highlight ----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedLake || !map.isStyleLoaded()) return;

    const lineId = `lake-grid-line-${selectedLake.id}`;
    if (map.getLayer(lineId)) {
      if (selectedGridId) {
        map.setPaintProperty(lineId, "line-width", [
          "case",
          ["==", ["get", "id"], selectedGridId],
          3.5,
          1.2,
        ]);
        map.setPaintProperty(lineId, "line-color", [
          "case",
          ["==", ["get", "id"], selectedGridId],
          "#ffffff",
          ["get", "color"],
        ]);
      } else {
        map.setPaintProperty(lineId, "line-width", 1.2);
        map.setPaintProperty(lineId, "line-color", ["get", "color"]);
      }
    }
  }, [selectedGridId, selectedLake]);

  // ---------------- Boundary Editing Init ----------------
  useEffect(() => {
    if (isEditingBoundary && selectedLake) {
      setEditName(selectedLake.name);
      setEditZone(selectedLake.zone || "South");
      if (selectedLake.boundary && selectedLake.boundary.length >= 3) {
        setEditVertices([...selectedLake.boundary]);
      }
    } else {
      setEditVertices([]);
    }
  }, [isEditingBoundary, selectedLake]);

  // ---------------- Boundary Editing Vertex Markers ----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    vertexMarkers.current.forEach((m) => m.remove());
    vertexMarkers.current = [];

    const src = map.getSource("custom-boundary-edit-src") as mapboxgl.GeoJSONSource | undefined;

    if (!isEditingBoundary || !editVertices.length) {
      if (src && map.isStyleLoaded()) src.setData({ type: "FeatureCollection", features: [] });
      return;
    }

    editVertices.forEach((pt, index) => {
      const el = document.createElement("div");
      el.className =
        "flex size-4 items-center justify-center rounded-full border-2 border-white bg-cyan-400 font-mono text-[9px] font-bold text-black shadow-xl cursor-move hover:scale-150 transition-transform";
      el.innerText = String(index + 1);

      const marker = new mapboxgl.Marker({ element: el, draggable: true, anchor: "center" })
        .setLngLat(pt)
        .addTo(map);

      marker.on("dragend", () => {
        const lngLat = marker.getLngLat();
        setEditVertices((prev) => {
          const next = [...prev];
          next[index] = [lngLat.lng, lngLat.lat];
          return next;
        });
      });

      vertexMarkers.current.push(marker);
    });

    if (src && map.isStyleLoaded()) {
      if (editVertices.length >= 3) {
        const closed = [...editVertices, editVertices[0]!];
        src.setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "Polygon", coordinates: [closed] },
              properties: {},
            },
          ],
        });
      } else if (editVertices.length === 2) {
        src.setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "LineString", coordinates: editVertices },
              properties: {},
            },
          ],
        });
      }
    }
  }, [editVertices, isEditingBoundary]);

  function initBoundaryDrawingSource(map: mapboxgl.Map) {
    if (!map || !map.isStyleLoaded() || map.getSource("custom-boundary-edit-src")) return;
    map.addSource("custom-boundary-edit-src", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    map.addLayer({
      id: "custom-boundary-edit-fill",
      type: "fill",
      source: "custom-boundary-edit-src",
      paint: {
        "fill-color": "#00e5ff",
        "fill-opacity": 0.18,
      },
    });
    map.addLayer({
      id: "custom-boundary-edit-line",
      type: "line",
      source: "custom-boundary-edit-src",
      paint: {
        "line-color": "#00e5ff",
        "line-width": 2.5,
        "line-dasharray": [2, 1],
      },
    });
  }

  // ---------------- Uniform Grid Generation ----------------
  function metersToLngLatOffset(lat: number, meters: number): [number, number] {
    return [meters / (111320 * Math.cos((lat * Math.PI) / 180)), meters / 111320];
  }

  function computeUniformGrids(lake: LakeEntity): GridResult {
    const closed = [...lake.boundary];
    if (closed[0]![0] !== closed[closed.length - 1]![0] || closed[0]![1] !== closed[closed.length - 1]![1]) {
      closed.push(closed[0]!);
    }
    const boundaryPoly = turf.polygon([closed]);

    const bbox = turf.bbox(boundaryPoly as never) as [number, number, number, number];
    const totalAreaM2 = turf.area(boundaryPoly as never);

    const targetCells = 45;
    const cellM = clamp(Math.sqrt(totalAreaM2 / targetCells), 30, 160);
    const [dLng, dLat] = metersToLngLatOffset(lake.lat, cellM);
    const [west, south, east, north] = bbox;

    const rawCells: { poly: GeoJSON.Polygon | GeoJSON.MultiPolygon; cx: number; cy: number; col: number; row: number }[] = [];
    let row = 0;

    for (let y = south; y <= north && rawCells.length < 150; y += dLat, row++) {
      let col = 0;
      for (let x = west; x <= east; x += dLng, col++) {
        const cellCenter = turf.point([x + dLng / 2, y + dLat / 2]);
        const isCenterInside = turf.booleanPointInPolygon(cellCenter, boundaryPoly as never);

        const square = turf.polygon([
          [
            [x, y],
            [x + dLng, y],
            [x + dLng, y + dLat],
            [x, y + dLat],
            [x, y],
          ],
        ]);

        let cellPoly: GeoJSON.Polygon | GeoJSON.MultiPolygon | null = null;

        try {
          const hit = turf.intersect(
            turf.featureCollection([square, boundaryPoly as never]) as never,
          ) as GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon> | null;
          if (hit && hit.geometry) {
            const area = turf.area(hit as never);
            if (area > cellM * cellM * 0.08) {
              cellPoly = hit.geometry;
            }
          }
        } catch {
          /* noop */
        }

        if (!cellPoly && isCenterInside) {
          cellPoly = square.geometry;
        }

        if (!cellPoly) continue;

        const c = turf.centroid(cellPoly as never).geometry.coordinates as [number, number];
        rawCells.push({ poly: cellPoly, cx: c[0], cy: c[1], col, row });
      }
    }

    const [sLng, sLat] = lake.startPoint;
    const ranked = rawCells
      .map((c) => ({ ...c, d: (c.cx - sLng) ** 2 + (c.cy - sLat) ** 2 }))
      .sort((a, b) => a.d - b.d);

    const prefix = (lake.name || "LAK").slice(0, 3).toUpperCase();
    const cells: GridSensorData[] = ranked.map((c, rank) => {
      const code = `${prefix}-${String(rank + 1).padStart(2, "0")}`;
      const cellId = `${lake.id}::grid${rank}`;
      return generateCellSensorData(lake, cellId, code, rank, [c.cx, c.cy], c.poly, ranked.length);
    });

    lake.grids = cells;
    return { boundary: boundaryPoly, cells };
  }

  function renderLakeGrids(lake: LakeEntity) {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded() || !lake.boundary || lake.boundary.length < 3) return;

    let result = gridCache.current[lake.id];
    if (!result) {
      result = computeUniformGrids(lake);
      gridCache.current[lake.id] = result;
    }

    activeLakeGrids.current.add(lake.id);

    // 1. Shoreline Boundary Layers
    const bndSrcId = `lake-bnd-src-${lake.id}`;
    const bndFillId = `lake-bnd-fill-${lake.id}`;
    const bndLineId = `lake-bnd-line-${lake.id}`;

    const bndSrc = map.getSource(bndSrcId) as mapboxgl.GeoJSONSource | undefined;
    if (bndSrc) {
      bndSrc.setData(result.boundary as never);
    } else {
      map.addSource(bndSrcId, {
        type: "geojson",
        data: result.boundary as never,
      });
      map.addLayer({
        id: bndFillId,
        type: "fill",
        source: bndSrcId,
        paint: {
          "fill-color": "#00e5ff",
          "fill-opacity": 0.08,
        },
      });
      map.addLayer({
        id: bndLineId,
        type: "line",
        source: bndSrcId,
        paint: {
          "line-color": "#00e5ff",
          "line-width": 2.5,
          "line-opacity": 0.95,
        },
      });
    }

    // 2. Uniform Grid Layers
    const gridSrcId = `lake-grid-src-${lake.id}`;
    const gridFillId = `lake-grid-fill-${lake.id}`;
    const gridLineId = `lake-grid-line-${lake.id}`;

    const geojsonFeatures = result.cells.map((g) => ({
      type: "Feature" as const,
      geometry: g.geometry,
      properties: {
        id: g.id,
        code: g.code,
        state: g.state,
        color: g.color,
      },
    }));

    const gridSrc = map.getSource(gridSrcId) as mapboxgl.GeoJSONSource | undefined;
    if (gridSrc) {
      gridSrc.setData({ type: "FeatureCollection", features: geojsonFeatures } as never);
    } else {
      map.addSource(gridSrcId, {
        type: "geojson",
        data: { type: "FeatureCollection", features: geojsonFeatures } as never,
      });

      map.addLayer({
        id: gridFillId,
        type: "fill",
        source: gridSrcId,
        paint: {
          "fill-color": ["get", "color"],
          "fill-opacity": ["match", ["get", "state"], "cleaned", 0.35, "active", 0.45, 0.2],
        },
      });

      map.addLayer({
        id: gridLineId,
        type: "line",
        source: gridSrcId,
        paint: {
          "line-color": ["get", "color"],
          "line-width": 1.2,
          "line-opacity": 0.9,
        },
      });

      map.on("mouseenter", gridFillId, () => {
        if (!isEditingRef.current) map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", gridFillId, () => {
        map.getCanvas().style.cursor = "";
      });
      map.on("click", gridFillId, (e) => {
        if (isEditingRef.current) return;
        const f = e.features?.[0];
        if (!f) return;
        const cellId = f.properties?.id;
        const targetGrid = result.cells.find((c) => c.id === cellId);
        if (targetGrid) {
          e.originalEvent.stopPropagation();
          onSelectGrid(targetGrid);
        }
      });
    }
  }

  function cleanupAllGrids() {
    const map = mapRef.current;
    if (!map) return;
    activeLakeGrids.current.forEach((lakeId) => {
      [`lake-grid-fill-${lakeId}`, `lake-grid-line-${lakeId}`, `lake-bnd-fill-${lakeId}`, `lake-bnd-line-${lakeId}`].forEach((id) => {
        if (map.getLayer(id)) map.removeLayer(id);
      });
      if (map.getSource(`lake-grid-src-${lakeId}`)) map.removeSource(`lake-grid-src-${lakeId}`);
      if (map.getSource(`lake-bnd-src-${lakeId}`)) map.removeSource(`lake-bnd-src-${lakeId}`);
    });
    activeLakeGrids.current.clear();
  }

  return (
    <div className="relative h-full w-full">
      <div ref={container} className="absolute inset-0 h-full w-full" />

      {/* Floating Notice Toast */}
      {detectionNotice && (
        <div className="absolute top-4 left-1/2 z-[850] -translate-x-1/2 rounded-lg border border-amber-500/40 bg-background/95 px-4 py-2 text-xs font-semibold text-amber-500 shadow-xl backdrop-blur-md animate-in fade-in">
          {detectionNotice}
        </div>
      )}

      {/* Floating Toolbar when Boundary Editing is Active with Editable Lake Name & Zone */}
      {isEditingBoundary && selectedLake && (
        <div className="absolute top-4 left-1/2 z-[800] flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-xl border border-primary/40 bg-background/95 p-2.5 shadow-2xl backdrop-blur-xl animate-in zoom-in-95">
          {/* Editable Name Input */}
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-primary">
              Lake Name:
            </span>
            <input
              type="text"
              required
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="e.g. Hosakerahalli Lake"
              className="w-44 rounded-lg border border-border bg-secondary/80 px-2.5 py-1 text-xs font-bold text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary/30"
            />
          </div>

          {/* Editable Zone Select */}
          <select
            value={editZone}
            onChange={(e) => setEditZone(e.target.value)}
            className="rounded-lg border border-border bg-secondary/80 px-2 py-1 text-xs text-foreground outline-none focus:border-primary"
          >
            {ZONES.map((z) => (
              <option key={z} value={z}>
                {z} Zone
              </option>
            ))}
          </select>

          <span className="font-mono text-[11px] text-muted-foreground">
            ({editVertices.length} vertices)
          </span>

          <div className="h-4 w-px bg-border mx-0.5" />

          <button
            type="button"
            onClick={() => setEditVertices((prev) => prev.slice(0, -1))}
            disabled={editVertices.length === 0}
            className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            Undo
          </button>

          <button
            type="button"
            onClick={() => setEditVertices([])}
            disabled={editVertices.length === 0}
            className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-destructive hover:bg-destructive/10 disabled:opacity-40"
          >
            Clear
          </button>

          <button
            type="button"
            onClick={() => {
              if (editVertices.length >= 3 && editName.trim()) {
                onSaveCustomBoundary(selectedLake.id, editVertices, editName.trim(), editZone);
                delete gridCache.current[selectedLake.id];
              }
            }}
            disabled={editVertices.length < 3 || !editName.trim()}
            className="rounded-lg bg-emerald-500 px-3.5 py-1 text-xs font-bold text-white shadow-sm hover:bg-emerald-600 disabled:opacity-40 transition-colors"
          >
            Save & Lock Boundary (Permanent)
          </button>

          <button
            type="button"
            onClick={onCancelEditBoundary}
            className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
