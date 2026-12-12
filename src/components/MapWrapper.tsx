import React, { useRef, useEffect, useState, useMemo } from 'react';
import { StyleSheet, View, Text, TouchableOpacity, Linking, Platform } from 'react-native';
import { WebView } from 'react-native-webview';
import { Layers, Map as MapIcon, Crosshair, Navigation, WifiOff, Radio } from 'lucide-react-native';
import { DeviceState, GeofenceZone } from '../lib/types';
import { getThemePalette } from '../theme/tokens';

interface FleetMapUnit {
    id: string;
    lat: number;
    lng: number;
    status: DeviceState;
    trail: [number, number][];
}

interface MapProps {
    units: FleetMapUnit[];
    selectedUnitId: string;
    zones: GeofenceZone[];
    replayPath: [number, number][];
    breadcrumbPath: [number, number][];
    offlineMode: boolean;
    isDarkMode: boolean;
    onSelectUnit: (unitId: string) => void;
}

const MapLibreHTML = `
<!DOCTYPE html>
<html>
<head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
    <script src="https://unpkg.com/maplibre-gl@3.6.2/dist/maplibre-gl.js"></script>
    <link href="https://unpkg.com/maplibre-gl@3.6.2/dist/maplibre-gl.css" rel="stylesheet" />
    <style>
        body { margin: 0; padding: 0; background: #060b16; overflow: hidden; font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
        #map { position: absolute; top: 0; bottom: 0; width: 100%; height: 100%; }

        @keyframes pulseRing {
            0% { transform: translate(-50%, -50%) scale(0.8); opacity: 0.85; }
            100% { transform: translate(-50%, -50%) scale(2.5); opacity: 0; }
        }

        .ff-marker-wrap {
            position: relative;
            display: flex;
            flex-direction: column;
            align-items: center;
            cursor: pointer;
            background: transparent;
            border: none;
            padding: 0;
        }

        .ff-pulse-ring {
            position: absolute;
            top: 14px;
            left: 50%;
            width: 28px;
            height: 28px;
            border-radius: 50%;
            animation: pulseRing 1.6s cubic-bezier(0.22, 1, 0.36, 1) infinite;
            pointer-events: none;
        }

        .ff-dot {
            width: 22px;
            height: 22px;
            border-radius: 50%;
            border: 2.5px solid #ffffff;
            box-shadow: 0 3px 10px rgba(0, 0, 0, 0.55);
            position: relative;
            z-index: 2;
            transition: transform 0.2s ease;
        }

        .ff-marker-wrap.is-selected .ff-dot {
            width: 26px;
            height: 26px;
            border-width: 3px;
            box-shadow: 0 0 0 3px rgba(249, 115, 22, 0.45), 0 4px 14px rgba(0, 0, 0, 0.65);
        }

        .ff-label {
            margin-top: 4px;
            padding: 2px 6px;
            border-radius: 6px;
            background: rgba(6, 11, 22, 0.86);
            color: #f8fafc;
            font-size: 10px;
            font-weight: 800;
            letter-spacing: 0.4px;
            border: 1px solid rgba(255, 255, 255, 0.18);
            white-space: nowrap;
            z-index: 2;
        }

        .ff-marker-wrap.is-selected .ff-label {
            background: #f97316;
            color: #ffffff;
            border-color: #ffffff;
        }

        .maplibregl-ctrl-top-left { top: 12px; left: 12px; }
        .maplibregl-ctrl-group {
            background: rgba(17, 26, 46, 0.85) !important;
            border: 1px solid rgba(255, 255, 255, 0.14) !important;
            border-radius: 12px !important;
            overflow: hidden;
        }
        .maplibregl-ctrl-icon { filter: invert(1); }
    </style>
</head>
<body>
    <div id="map"></div>
    <script>
        let map;
        let markers = {};
        let currentMode = null;
        let currentLayer = 'vector';
        let currentOffline = false;
        let isUserInteracting = false;
        let userInteractTimeout = null;
        let lastAutoCenterAt = 0;
        let lastSelectedUnitId = null;
        let selectedUnit = null;
        let latestCoords = [80.658042, 16.508948];

        const STYLES = {
            dark: 'https://tiles.openfreemap.org/styles/dark',
            light: 'https://tiles.openfreemap.org/styles/bright',
            offline: {
                "version": 8,
                "sources": {},
                "layers": [{
                    "id": "offline-background",
                    "type": "background",
                    "paint": {
                        "background-color": "#09111f"
                    }
                }]
            },
            satellite: {
                "version": 8,
                "sources": {
                    "satellite": {
                        "type": "raster",
                        "tiles": ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
                        "tileSize": 256,
                        "attribution": "Esri"
                    }
                },
                "layers": [{
                    "id": "satellite",
                    "type": "raster",
                    "source": "satellite"
                }]
            }
        };

        function add3DLayer() {
            if (currentLayer === 'satellite' || currentOffline) return;
            if (map.getLayer('3d-buildings')) return;

            const layers = map.getStyle().layers;
            let labelLayerId;
            for (let i = 0; i < layers.length; i++) {
                if (layers[i].type === 'symbol' && layers[i].layout['text-field']) {
                    labelLayerId = layers[i].id;
                    break;
                }
            }

            map.addLayer({
                'id': '3d-buildings',
                'source': 'openmaptiles',
                'source-layer': 'building',
                'type': 'fill-extrusion',
                'minzoom': 14,
                'paint': {
                    'fill-extrusion-color': currentMode ? '#1e293b' : '#cbd5e1',
                    'fill-extrusion-height': ['get', 'render_height'],
                    'fill-extrusion-base': ['get', 'render_min_height'],
                    'fill-extrusion-opacity': 0.82,
                    'fill-extrusion-vertical-gradient': true
                }
            }, labelLayerId);
        }

        function markerColor(status) {
            if (status === 'EMERGENCY') return '#ef4444';
            if (status === 'SOS') return '#a855f7';
            if (status === 'WARNING') return '#f59e0b';
            if (status === 'OFFLINE') return '#64748b';
            return '#10b981';
        }

        function shortUnitLabel(id) {
            return id.replace('firefighter_', 'FF-').toUpperCase();
        }

        function applyMarkerState(el, unit, isSelected) {
            const color = markerColor(unit.status);
            const isCritical = unit.status === 'EMERGENCY' || unit.status === 'SOS';
            el.className = 'ff-marker-wrap' + (isSelected ? ' is-selected' : '');

            const dot = el.querySelector('.ff-dot');
            if (dot) dot.style.background = color;

            const pulse = el.querySelector('.ff-pulse-ring');
            if (pulse) {
                pulse.style.display = (isSelected || isCritical) ? 'block' : 'none';
                pulse.style.background = isCritical ? 'rgba(239, 68, 68, 0.55)' : 'rgba(249, 115, 22, 0.45)';
            }
        }

        function createMarkerElement(unit, isSelected) {
            const el = document.createElement('button');
            el.type = 'button';
            el.title = unit.id;

            const pulse = document.createElement('span');
            pulse.className = 'ff-pulse-ring';

            const dot = document.createElement('span');
            dot.className = 'ff-dot';

            const label = document.createElement('span');
            label.className = 'ff-label';
            label.textContent = shortUnitLabel(unit.id);

            el.appendChild(pulse);
            el.appendChild(dot);
            el.appendChild(label);

            applyMarkerState(el, unit, isSelected);

            el.onclick = () => {
                if (window.ReactNativeWebView) {
                    window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'selectUnit', unitId: unit.id }));
                }
            };
            return el;
        }

        function toCircle(center, radiusMeters, points = 48) {
            const coords = [];
            const lat = center[1] * Math.PI / 180;
            const lng = center[0] * Math.PI / 180;
            const d = radiusMeters / 6378137;
            for (let i = 0; i <= points; i++) {
                const brng = (2 * Math.PI * i) / points;
                const lat2 = Math.asin(Math.sin(lat) * Math.cos(d) + Math.cos(lat) * Math.sin(d) * Math.cos(brng));
                const lng2 = lng + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(lat), Math.cos(d) - Math.sin(lat) * Math.sin(lat2));
                coords.push([lng2 * 180 / Math.PI, lat2 * 180 / Math.PI]);
            }
            return coords;
        }

        function setupOverlay() {
            if (!map.getSource('trail')) {
                map.addSource('trail', {
                    'type': 'geojson',
                    'data': { 'type': 'Feature', 'geometry': { 'type': 'LineString', 'coordinates': [] } }
                });
            }

            if (!map.getLayer('trail-layer')) {
                map.addLayer({
                    'id': 'trail-layer',
                    'type': 'line',
                    'source': 'trail',
                    'layout': { 'line-join': 'round', 'line-cap': 'round' },
                    'paint': { 'line-color': '#38bdf8', 'line-width': 5, 'line-opacity': 0.85 }
                });
            }

            if (!map.getSource('replay')) {
                map.addSource('replay', {
                    'type': 'geojson',
                    'data': { 'type': 'Feature', 'geometry': { 'type': 'LineString', 'coordinates': [] } }
                });
            }

            if (!map.getSource('breadcrumb-line')) {
                map.addSource('breadcrumb-line', {
                    'type': 'geojson',
                    'data': { 'type': 'Feature', 'geometry': { 'type': 'LineString', 'coordinates': [] } }
                });
            }

            if (!map.getLayer('breadcrumb-line-layer')) {
                map.addLayer({
                    'id': 'breadcrumb-line-layer',
                    'type': 'line',
                    'source': 'breadcrumb-line',
                    'layout': { 'line-join': 'round', 'line-cap': 'round' },
                    'paint': {
                        'line-color': '#f59e0b',
                        'line-width': 3,
                        'line-opacity': 0.95,
                        'line-dasharray': [0.8, 1.8]
                    }
                });
            }

            if (!map.getSource('breadcrumb-points')) {
                map.addSource('breadcrumb-points', {
                    'type': 'geojson',
                    'data': { 'type': 'FeatureCollection', 'features': [] }
                });
            }

            if (!map.getLayer('breadcrumb-points-layer')) {
                map.addLayer({
                    'id': 'breadcrumb-points-layer',
                    'type': 'circle',
                    'source': 'breadcrumb-points',
                    'paint': {
                        'circle-radius': 3.5,
                        'circle-color': '#fbbf24',
                        'circle-stroke-color': '#0f172a',
                        'circle-stroke-width': 1.2,
                        'circle-opacity': 0.95,
                    }
                });
            }

            if (!map.getLayer('replay-layer')) {
                map.addLayer({
                    'id': 'replay-layer',
                    'type': 'line',
                    'source': 'replay',
                    'layout': { 'line-join': 'round', 'line-cap': 'round' },
                    'paint': {
                        'line-color': '#22d3ee',
                        'line-width': 4,
                        'line-opacity': 0.95,
                        'line-dasharray': [1.5, 1.5]
                    }
                });
            }

            if (!map.getSource('zones')) {
                map.addSource('zones', {
                    type: 'geojson',
                    data: { type: 'FeatureCollection', features: [] }
                });
            }

            if (!map.getLayer('zones-fill')) {
                map.addLayer({
                    id: 'zones-fill',
                    type: 'fill',
                    source: 'zones',
                    paint: {
                        'fill-color': ['match', ['get', 'zoneType'], 'SAFE', '#10b981', '#ef4444'],
                        'fill-opacity': 0.16,
                    }
                });
            }

            if (!map.getLayer('zones-outline')) {
                map.addLayer({
                    id: 'zones-outline',
                    type: 'line',
                    source: 'zones',
                    paint: {
                        'line-color': ['match', ['get', 'zoneType'], 'SAFE', '#10b981', '#ef4444'],
                        'line-width': 2,
                        'line-opacity': 0.88,
                    }
                });
            }
        }

        function updateMarkers(units, selectedUnitId) {
            const nextIds = {};
            units.forEach(unit => {
                nextIds[unit.id] = true;
                const isSelected = unit.id === selectedUnitId;
                if (!markers[unit.id]) {
                    markers[unit.id] = new maplibregl.Marker({ element: createMarkerElement(unit, isSelected), anchor: 'top' })
                        .setLngLat([unit.lng, unit.lat])
                        .addTo(map);
                } else {
                    markers[unit.id].setLngLat([unit.lng, unit.lat]);
                    applyMarkerState(markers[unit.id].getElement(), unit, isSelected);
                }
            });

            Object.keys(markers).forEach(id => {
                if (!nextIds[id]) {
                    markers[id].remove();
                    delete markers[id];
                }
            });
        }

        function updateTrail(units, selectedUnitId) {
            const selected = units.find(u => u.id === selectedUnitId) || units[0] || null;
            selectedUnit = selected;
            if (!selected) return;
            latestCoords = [selected.lng, selected.lat];
            const coords = selected.trail.map(p => [p[1], p[0]]);
            const source = map.getSource('trail');
            if (source) {
                source.setData({
                    type: 'Feature',
                    geometry: { type: 'LineString', coordinates: coords }
                });
            }

            const now = Date.now();
            const selectedChanged = lastSelectedUnitId !== selectedUnitId;
            const shouldCenter = !isUserInteracting && (selectedChanged || now - lastAutoCenterAt > 1500);
            if (shouldCenter) {
                map.easeTo({ center: latestCoords, duration: selectedChanged ? 900 : 650, essential: true });
                lastAutoCenterAt = now;
            }
            lastSelectedUnitId = selectedUnitId;
        }

        function updateReplayPath(replayPath) {
            const source = map.getSource('replay');
            if (source) {
                source.setData({
                    type: 'Feature',
                    geometry: {
                        type: 'LineString',
                        coordinates: replayPath.map(p => [p[1], p[0]])
                    }
                });
            }
        }

        function updateBreadcrumbPath(breadcrumbPath) {
            const lineSource = map.getSource('breadcrumb-line');
            if (lineSource) {
                lineSource.setData({
                    type: 'Feature',
                    geometry: {
                        type: 'LineString',
                        coordinates: breadcrumbPath.map(p => [p[1], p[0]])
                    }
                });
            }

            const pointsSource = map.getSource('breadcrumb-points');
            if (pointsSource) {
                pointsSource.setData({
                    type: 'FeatureCollection',
                    features: breadcrumbPath.map((p, index) => ({
                        type: 'Feature',
                        properties: { step: index },
                        geometry: {
                            type: 'Point',
                            coordinates: [p[1], p[0]],
                        }
                    }))
                });
            }
        }

        function updateZones(zones) {
            const source = map.getSource('zones');
            if (!source) return;
            const features = zones.map(zone => ({
                type: 'Feature',
                properties: { zoneType: zone.type, zoneId: zone.id, name: zone.name },
                geometry: {
                    type: 'Polygon',
                    coordinates: [toCircle([zone.center.lng, zone.center.lat], zone.radiusMeters)]
                }
            }));
            source.setData({ type: 'FeatureCollection', features });
        }

        window.updateData = (data) => {
            if (!map) {
                currentMode = data.isDarkMode;
                currentLayer = data.layerType || 'vector';
                currentOffline = !!data.offlineMode;
                const first = data.units?.[0];
                latestCoords = first ? [first.lng, first.lat] : [80.658042, 16.508948];

                let initialStyle = currentOffline
                    ? STYLES.offline
                    : (currentLayer === 'satellite' ? STYLES.satellite : (data.isDarkMode ? STYLES.dark : STYLES.light));

                map = new maplibregl.Map({
                    container: 'map',
                    style: initialStyle,
                    center: latestCoords,
                    zoom: 17,
                    pitch: 60,
                    bearing: -17,
                    antialias: true,
                    interactive: true,
                    dragRotate: true,
                    touchZoomRotate: true,
                    touchPitch: true,
                    pitchWithRotate: true
                });

                map.addControl(new maplibregl.NavigationControl({
                    showCompass: true,
                    showZoom: false,
                    visualizePitch: true
                }), 'top-left');

                map.on('style.load', () => {
                    if (currentLayer === 'vector') add3DLayer();
                    setupOverlay();
                    updateMarkers(data.units || [], data.selectedUnitId);
                    updateTrail(data.units || [], data.selectedUnitId);
                    updateReplayPath(data.replayPath || []);
                    updateBreadcrumbPath(data.breadcrumbPath || []);
                    updateZones(data.zones || []);
                });

                const onInteractStart = () => {
                    isUserInteracting = true;
                    if (userInteractTimeout) {
                        clearTimeout(userInteractTimeout);
                    }
                };

                const onInteractEnd = () => {
                    if (userInteractTimeout) {
                        clearTimeout(userInteractTimeout);
                    }
                    userInteractTimeout = setTimeout(() => {
                        isUserInteracting = false;
                    }, 1200);
                };

                map.on('dragstart', onInteractStart);
                map.on('zoomstart', onInteractStart);
                map.on('rotatestart', onInteractStart);
                map.on('pitchstart', onInteractStart);
                map.on('dragend', onInteractEnd);
                map.on('zoomend', onInteractEnd);
                map.on('rotateend', onInteractEnd);
                map.on('pitchend', onInteractEnd);
                return;
            }

            if (data.offlineMode !== undefined && !!data.offlineMode !== currentOffline) {
                currentOffline = !!data.offlineMode;
                const nextStyle = currentOffline
                    ? STYLES.offline
                    : (currentLayer === 'satellite' ? STYLES.satellite : (currentMode ? STYLES.dark : STYLES.light));
                map.setStyle(nextStyle);
                return;
            }

            if (data.layerType !== undefined && data.layerType !== currentLayer) {
                currentLayer = data.layerType;
                if (!currentOffline) {
                    map.setStyle(currentLayer === 'satellite' ? STYLES.satellite : (currentMode ? STYLES.dark : STYLES.light));
                }
                return;
            }

            if (data.isDarkMode !== undefined && data.isDarkMode !== currentMode) {
                currentMode = data.isDarkMode;
                if (currentLayer === 'vector' && !currentOffline) {
                    map.setStyle(data.isDarkMode ? STYLES.dark : STYLES.light);
                }
            }

            updateMarkers(data.units || [], data.selectedUnitId);
            updateTrail(data.units || [], data.selectedUnitId);
            updateReplayPath(data.replayPath || []);
            updateBreadcrumbPath(data.breadcrumbPath || []);
            updateZones(data.zones || []);
        };

        window.focusTarget = () => {
            if (map) {
                const coords = selectedUnit ? [selectedUnit.lng, selectedUnit.lat] : latestCoords;
                map.flyTo({
                    center: coords,
                    zoom: 18.5,
                    pitch: 65,
                    duration: 2000,
                    essential: true
                });
            }
        };

        function handleIncomingMessage(e) {
            try {
                const data = JSON.parse(e.data);
                if (data.type === 'update') window.updateData(data);
                if (data.type === 'focus') window.focusTarget();
            } catch(err) {}
        }

        document.addEventListener('message', handleIncomingMessage);
        window.addEventListener('message', handleIncomingMessage);
    </script>
</body>
</html>
`;

export default function MapWrapper({
    units,
    selectedUnitId,
    zones,
    replayPath,
    breadcrumbPath,
    offlineMode,
    isDarkMode,
    onSelectUnit,
}: MapProps) {
    const webViewRef = useRef<WebView>(null);
    const [layerType, setLayerType] = useState<'vector' | 'satellite'>('vector');
    const palette = useMemo(() => getThemePalette(isDarkMode), [isDarkMode]);

    const selectedUnit = useMemo(
        () => units.find(unit => unit.id === selectedUnitId) || units[0] || null,
        [units, selectedUnitId]
    );

    useEffect(() => {
        if (webViewRef.current) {
            const data = { type: 'update', units, selectedUnitId, zones, replayPath, breadcrumbPath, offlineMode, isDarkMode, layerType };
            webViewRef.current.postMessage(JSON.stringify(data));
        }
    }, [units, selectedUnitId, zones, replayPath, breadcrumbPath, offlineMode, isDarkMode, layerType]);

    const handleFocus = () => {
        if (webViewRef.current) {
            webViewRef.current.postMessage(JSON.stringify({ type: 'focus' }));
        }
    };

    const handleOpenDirections = () => {
        if (!selectedUnit) return;
        const url = Platform.select({
            ios: `maps://app?daddr=${selectedUnit.lat},${selectedUnit.lng}`,
            android: `google.navigation:q=${selectedUnit.lat},${selectedUnit.lng}`,
        });
        if (url) Linking.openURL(url);
    };

    const overlayBg = isDarkMode ? 'rgba(6, 11, 22, 0.82)' : 'rgba(255, 255, 255, 0.9)';
    const overlayBorder = isDarkMode ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.1)';
    const iconColor = isDarkMode ? '#f8fafc' : '#0f172a';

    return (
        <View style={[styles.container, { backgroundColor: palette.bgElevated }]}>
            <WebView
                ref={webViewRef}
                originWhitelist={['*']}
                source={{ html: MapLibreHTML }}
                style={styles.map}
                bounces={false}
                scrollEnabled={false}
                onMessage={(event) => {
                    try {
                        const payload = JSON.parse(event.nativeEvent.data);
                        if (payload?.type === 'selectUnit' && payload?.unitId) {
                            onSelectUnit(payload.unitId);
                        }
                    } catch {
                        // Ignore malformed postMessage payloads.
                    }
                }}
                onLoadEnd={() => {
                    const data = { type: 'update', units, selectedUnitId, zones, replayPath, breadcrumbPath, offlineMode, isDarkMode, layerType };
                    webViewRef.current?.postMessage(JSON.stringify(data));
                }}
            />

            {/* Floating Tactical Action Buttons */}
            <View style={styles.buttonContainer}>
                <TouchableOpacity
                    style={[styles.actionButton, { backgroundColor: palette.accent, borderColor: 'rgba(255,255,255,0.25)' }]}
                    onPress={handleOpenDirections}
                    accessibilityLabel="Navigate to selected firefighter"
                >
                    <Navigation size={18} color="#fff" strokeWidth={2.3} />
                </TouchableOpacity>

                <TouchableOpacity
                    style={[styles.actionButton, { backgroundColor: overlayBg, borderColor: overlayBorder }]}
                    onPress={handleFocus}
                    accessibilityLabel="Center map on selected firefighter"
                >
                    <Crosshair size={18} color={iconColor} strokeWidth={2.2} />
                </TouchableOpacity>

                <TouchableOpacity
                    style={[
                        styles.actionButton,
                        {
                            backgroundColor: layerType === 'satellite' ? palette.brand : overlayBg,
                            borderColor: layerType === 'satellite' ? palette.brand : overlayBorder,
                        },
                    ]}
                    onPress={() => setLayerType(layerType === 'vector' ? 'satellite' : 'vector')}
                    accessibilityLabel="Toggle satellite imagery"
                >
                    {layerType === 'vector'
                        ? <MapIcon size={18} color={iconColor} strokeWidth={2.2} />
                        : <Layers size={18} color="#fff" strokeWidth={2.2} />}
                </TouchableOpacity>
            </View>

            {/* Bottom-left Floating Coordinates & Layer HUD */}
            <View style={[styles.hudPill, { backgroundColor: overlayBg, borderColor: overlayBorder }]}>
                <View style={styles.hudRow}>
                    {offlineMode
                        ? <WifiOff size={12} color={palette.warning} />
                        : <Radio size={12} color={palette.success} />}
                    <Text style={[styles.hudTitle, { color: palette.text }]}>
                        {selectedUnit ? selectedUnit.id.replace('firefighter_', 'UNIT ') : 'NO TARGET'}
                    </Text>
                    <View style={[styles.hudBadge, { backgroundColor: offlineMode ? palette.warningSoft : palette.brandSoft }]}>
                        <Text style={[styles.hudBadgeText, { color: offlineMode ? palette.warning : palette.brand }]}>
                            {offlineMode ? 'OFFLINE' : (layerType === 'satellite' ? 'SAT' : '3D')}
                        </Text>
                    </View>
                </View>
                {selectedUnit && (
                    <Text style={[styles.hudCoords, { color: palette.subtext }]}>
                        {selectedUnit.lat.toFixed(5)}, {selectedUnit.lng.toFixed(5)}
                    </Text>
                )}
            </View>

            {/* Bottom-right Legend Pill */}
            <View style={[styles.legendPill, { backgroundColor: overlayBg, borderColor: overlayBorder }]}>
                <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: '#10b981' }]} />
                    <Text style={[styles.legendText, { color: palette.subtext }]}>Safe</Text>
                </View>
                <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: '#ef4444' }]} />
                    <Text style={[styles.legendText, { color: palette.subtext }]}>Danger</Text>
                </View>
                <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: '#f59e0b' }]} />
                    <Text style={[styles.legendText, { color: palette.subtext }]}>Path</Text>
                </View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        overflow: 'hidden',
        borderRadius: 20,
    },
    map: {
        flex: 1,
        opacity: 0.99,
    },
    buttonContainer: {
        position: 'absolute',
        top: 12,
        right: 12,
        gap: 8,
    },
    actionButton: {
        width: 40,
        height: 40,
        borderRadius: 12,
        borderWidth: 1,
        justifyContent: 'center',
        alignItems: 'center',
        elevation: 6,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.28,
        shadowRadius: 5,
    },
    hudPill: {
        position: 'absolute',
        bottom: 12,
        left: 12,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 12,
        borderWidth: 1,
        elevation: 4,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.25,
        shadowRadius: 4,
    },
    hudRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    hudTitle: {
        fontSize: 11,
        fontWeight: '800',
        letterSpacing: 0.6,
    },
    hudBadge: {
        paddingHorizontal: 5,
        paddingVertical: 1,
        borderRadius: 5,
    },
    hudBadgeText: {
        fontSize: 9,
        fontWeight: '800',
        letterSpacing: 0.4,
    },
    hudCoords: {
        fontSize: 10,
        fontWeight: '600',
        marginTop: 2,
        fontVariant: ['tabular-nums'],
    },
    legendPill: {
        position: 'absolute',
        bottom: 12,
        right: 12,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 12,
        borderWidth: 1,
    },
    legendItem: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    legendDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
    },
    legendText: {
        fontSize: 10,
        fontWeight: '700',
    },
});
