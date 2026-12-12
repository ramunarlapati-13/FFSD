import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import {
    View,
    Text,
    StyleSheet,
    ScrollView,
    TouchableOpacity,
    SafeAreaView,
    Vibration,
    Modal,
    Platform,
    StatusBar,
} from 'react-native';
import { ref, onValue, set, get } from 'firebase/database';
import { rtdb } from '../lib/firebase';
import {
    Thermometer,
    Droplets,
    Activity,
    ShieldCheck,
    AlertTriangle,
    Siren,
    Zap,
    WifiOff,
    Wind,
    AlertCircle,
    Moon,
    Sun,
    Flame,
    Radio,
    MapPin,
    Play,
    Pause,
    RotateCcw,
    ChevronLeft,
    ChevronRight,
    Clock,
    Route,
    Shield,
} from 'lucide-react-native';
import MapWrapper from '../components/MapWrapper';
import AnalyticsPanel, { SensorStatus } from '../components/AnalyticsPanel';
import { DeviceData, DeviceState, FirefighterUnit, GeofenceZone, HistoricalPoint, MovementState } from '../lib/types';
import AlarmPlayer, { AlarmPlayerRef } from '../components/AlarmPlayer';
import { getStatusStyle, getThemePalette } from '../theme/tokens';

const DEVICE_IDS = ['firefighter_01', 'firefighter_02'];

const DEFAULT_COORDS = { lat: 16.508948062198765, lng: 80.65804243873862 };

const DEFAULT_ZONES: GeofenceZone[] = [
    {
        id: 'safe-command',
        name: 'Command Safe Zone',
        type: 'SAFE',
        center: { lat: 16.508948062198765, lng: 80.65804243873862 },
        radiusMeters: 500,
    },
    {
        id: 'danger-heat-01',
        name: 'Heat Pocket A',
        type: 'DANGER',
        center: { lat: 16.5122, lng: 80.6625 },
        radiusMeters: 140,
    },
    {
        id: 'danger-radiation-01',
        name: 'Radiation Pocket B',
        type: 'DANGER',
        center: { lat: 16.5064, lng: 80.6544 },
        radiusMeters: 120,
    },
];

const HISTORY_WRITE_COOLDOWN_MS = 15000;
const ALERT_COOLDOWN_MS = 12000;
const REPLAY_SPEED_OPTIONS = [0.5, 1, 2, 4] as const;
const BREADCRUMB_DEPTH_OPTIONS = [20, 50, 100] as const;
const FIREFIGHTER_SEARCH_INTERVAL_MS = 1000;

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number) {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const R = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
}

function mapStatus(value: string): DeviceState {
    const normalized = (value ?? '').toUpperCase();
    if (normalized.includes('OFFLINE')) return 'OFFLINE';
    if (normalized.includes('EMERGENCY')) return 'EMERGENCY';
    if (normalized.includes('WARNING')) return 'WARNING';
    if (normalized.includes('SOS')) return 'SOS';
    return 'NORMAL';
}

function parseDatabaseTimestampMs(rtdbData: any): number | null {
    const candidates = [
        rtdbData?.ts,
        rtdbData?.timestamp,
        rtdbData?.lastUpdated,
        rtdbData?.last_update,
        rtdbData?.updatedAt,
    ];

    for (const candidate of candidates) {
        const numeric = Number(candidate);
        if (!Number.isFinite(numeric) || numeric <= 0) continue;
        // Handle second-based timestamps from devices.
        return numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    }

    return null;
}

function formatReplayTime(ts?: number) {
    if (!ts) return 'N/A';
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatUnitCallsign(id: string) {
    return id.replace('firefighter_', 'UNIT ').toUpperCase();
}

function parseZonesFromFirebase(raw: any): GeofenceZone[] {
    if (!raw) return [];
    const zones = Object.entries(raw)
        .map(([key, value]: [string, any]) => ({
            id: value?.id ?? key,
            name: value?.name ?? key,
            type: (value?.type === 'DANGER' ? 'DANGER' : 'SAFE') as GeofenceZone['type'],
            center: {
                lat: Number(value?.center?.lat ?? value?.lat ?? DEFAULT_COORDS.lat),
                lng: Number(value?.center?.lng ?? value?.lng ?? DEFAULT_COORDS.lng),
            },
            radiusMeters: Number(value?.radiusMeters ?? value?.radius ?? 100),
        }))
        .filter(zone => Number.isFinite(zone.center.lat) && Number.isFinite(zone.center.lng) && Number.isFinite(zone.radiusMeters) && zone.radiusMeters > 0);
    return zones;
}

function parseIncomingData(deviceId: string, rtdbData: any): DeviceData {
    const rawLat: number = rtdbData.gps?.lat ?? 0;
    const rawLng: number = rtdbData.gps?.lng ?? 0;
    const hasGpsFix = rawLat !== 0 && rawLng !== 0;

    return {
        device_id: deviceId,
        temperature: rtdbData.temperature ?? null,
        humidity: rtdbData.humidity ?? null,
        gas: rtdbData.gas_ppm ?? 0,
        falling: rtdbData.fall_detected ?? false,
        movement: (rtdbData.movement === 'MOVING' ? 'MOVING' : 'STILL') as MovementState,
        status: mapStatus(rtdbData.device_state || ''),
        battery: 100,
        signal: rtdbData.gps_status === 'OK' ? 100 : rtdbData.gps_status === 'MOCK' ? 80 : 20,
        packetLoss: 0,
        latency: 50,
        location: {
            lat: hasGpsFix ? rawLat : DEFAULT_COORDS.lat,
            lng: hasGpsFix ? rawLng : DEFAULT_COORDS.lng,
        },
    };
}

export default function Dashboard() {
    const [isDarkMode, setIsDarkMode] = useState(true);
    const [fleet, setFleet] = useState<Record<string, FirefighterUnit>>({});
    const [selectedUnitId, setSelectedUnitId] = useState<string>(DEVICE_IDS[0]);
    const [clockTick, setClockTick] = useState<number>(Date.now());
    const [zones, setZones] = useState<GeofenceZone[]>(DEFAULT_ZONES);
    const [zonesSource, setZonesSource] = useState<'firebase' | 'fallback'>('fallback');

    const palette = useMemo(() => getThemePalette(isDarkMode), [isDarkMode]);
    const toggleTheme = () => setIsDarkMode(prev => !prev);

    const [alertVisible, setAlertVisible] = useState(false);
    const [alertMessage, setAlertMessage] = useState('');
    const [activeAlertUnitId, setActiveAlertUnitId] = useState<string | null>(null);
    const [activeAlertAutoDismissOnNormal, setActiveAlertAutoDismissOnNormal] = useState(false);
    const [sensorStatusByUnit, setSensorStatusByUnit] = useState<Record<string, SensorStatus>>({});

    const alarmRef = useRef<AlarmPlayerRef>(null);
    const selectedUnitRef = useRef<string>(DEVICE_IDS[0]);
    const historyWriteRef = useRef<Record<string, number>>({});
    const alertCooldownRef = useRef<Record<string, number>>({});
    const geofenceStateRef = useRef<Record<string, { outsideSafe: boolean; dangerZones: string[] }>>({});

    // Replay state
    const [isReplayMode, setIsReplayMode] = useState(false);
    const [replayWindowHours, setReplayWindowHours] = useState(1);
    const [replayData, setReplayData] = useState<HistoricalPoint[]>([]);
    const [replayCursor, setReplayCursor] = useState(0);
    const [isReplayPlaying, setIsReplayPlaying] = useState(false);
    const [replaySpeed, setReplaySpeed] = useState<number>(1);
    const [offlineMapMode, setOfflineMapMode] = useState(false);
    const [breadcrumbMode, setBreadcrumbMode] = useState(true);
    const [breadcrumbDepth, setBreadcrumbDepth] = useState<(typeof BREADCRUMB_DEPTH_OPTIONS)[number]>(50);
    const [perSecondSearchEnabled] = useState(true);

    // Analytics state
    const [tempHistory, setTempHistory] = useState<{ time: string; temp: number }[]>([]);
    const [movementHistory, setMovementHistory] = useState<{ time: string; moving: number }[]>([]);
    const [statusCounts, setStatusCounts] = useState<{ name: string; value: number; color: string }[]>([
        { name: 'Normal', value: 0, color: '#10b981' },
        { name: 'Warning', value: 0, color: '#f59e0b' },
        { name: 'Emergency', value: 0, color: '#ef4444' },
        { name: 'SOS', value: 0, color: '#a855f7' },
    ]);

    const pushAnalytics = useCallback((temp: number | null, movement: MovementState, status: string) => {
        const time = new Date().toLocaleTimeString();
        if (temp !== -999 && temp != null) {
            setTempHistory(prev => [...prev.slice(-59), { time, temp }]);
        }
        setMovementHistory(prev => [...prev.slice(-59), { time, moving: movement === 'MOVING' ? 1 : 0 }]);
        setStatusCounts(prev => prev.map(s => {
            const match =
                (s.name === 'Normal' && status === 'NORMAL') ||
                (s.name === 'Warning' && status === 'WARNING') ||
                (s.name === 'Emergency' && status === 'EMERGENCY') ||
                (s.name === 'SOS' && status === 'SOS');
            return match ? { ...s, value: s.value + 1 } : s;
        }));
    }, []);

    const dismissAlert = useCallback(() => {
        Vibration.cancel();
        alarmRef.current?.stop();
        setAlertVisible(false);
        setAlertMessage('');
        setActiveAlertUnitId(null);
        setActiveAlertAutoDismissOnNormal(false);
    }, []);

    const triggerAlert = useCallback(async (
        unitId: string,
        alertType: string,
        body: string,
        withAlarm: boolean,
        options?: { autoDismissOnNormal?: boolean }
    ) => {
        const cooldownKey = `${unitId}:${alertType}`;
        const now = Date.now();
        const lastTs = alertCooldownRef.current[cooldownKey] ?? 0;
        if (now - lastTs < ALERT_COOLDOWN_MS) return;
        alertCooldownRef.current[cooldownKey] = now;

        if (withAlarm) {
            Vibration.vibrate([0, 5000, 1000, 5000], false);
            alarmRef.current?.play();
            setAlertMessage(`${unitId} needs attention!\n${body}`);
            setActiveAlertUnitId(unitId);
            setActiveAlertAutoDismissOnNormal(!!options?.autoDismissOnNormal);
            setAlertVisible(true);
        }
    }, []);

    const evaluateGeofence = useCallback(async (unit: DeviceData) => {
        const safeZones = zones.filter(zone => zone.type === 'SAFE');
        const dangerZones = zones.filter(zone => zone.type === 'DANGER');

        const insideAnySafe = safeZones.length === 0
            ? true
            : safeZones.some(zone =>
                haversineMeters(unit.location.lat, unit.location.lng, zone.center.lat, zone.center.lng) <= zone.radiusMeters
            );

        const activeDangerZones = dangerZones
            .filter(zone => haversineMeters(unit.location.lat, unit.location.lng, zone.center.lat, zone.center.lng) <= zone.radiusMeters)
            .map(zone => zone.name);

        const previousState = geofenceStateRef.current[unit.device_id] ?? { outsideSafe: false, dangerZones: [] };
        const outsideSafe = !insideAnySafe;

        if (!previousState.outsideSafe && outsideSafe) {
            await triggerAlert(
                unit.device_id,
                'SAFE ZONE BREACH',
                `${unit.device_id} left all safe zones. Check movement immediately.`,
                false
            );
        }

        for (const zoneName of activeDangerZones) {
            if (!previousState.dangerZones.includes(zoneName)) {
                await triggerAlert(
                    unit.device_id,
                    'DANGER ZONE ENTRY',
                    `${unit.device_id} entered danger zone: ${zoneName}.`,
                    true
                );
            }
        }

        geofenceStateRef.current[unit.device_id] = {
            outsideSafe,
            dangerZones: activeDangerZones,
        };
    }, [triggerAlert, zones]);

    const writeIncidentHistory = useCallback(async (unit: DeviceData) => {
        const now = Date.now();
        const lastWrite = historyWriteRef.current[unit.device_id] ?? 0;
        if (now - lastWrite < HISTORY_WRITE_COOLDOWN_MS) return;
        historyWriteRef.current[unit.device_id] = now;

        const historyPath = ref(rtdb, `incident_history/${unit.device_id}/${now}`);
        await set(historyPath, {
            ts: now,
            lat: unit.location.lat,
            lng: unit.location.lng,
            temperature: unit.temperature,
            humidity: unit.humidity,
            gas: unit.gas ?? 0,
            falling: unit.falling ?? false,
            movement: unit.movement,
            status: unit.status,
        });
    }, []);

    const loadReplayData = useCallback(async (unitId: string, windowHours: number) => {
        const cutoff = Date.now() - windowHours * 60 * 60 * 1000;
        const snapshot = await get(ref(rtdb, `incident_history/${unitId}`));
        if (!snapshot.exists()) {
            setReplayData([]);
            setReplayCursor(0);
            return;
        }

        const raw = snapshot.val() as Record<string, HistoricalPoint>;
        const points = Object.values(raw)
            .filter(point => point?.ts >= cutoff)
            .sort((a, b) => a.ts - b.ts);

        setReplayData(points);
        setReplayCursor(points.length > 0 ? points.length - 1 : 0);
    }, []);

    const processIncomingData = useCallback(async (deviceId: string, rtdbData: any, source: 'realtime' | 'poll') => {
        const data = parseIncomingData(deviceId, rtdbData);
        const databaseHeartbeatMs = parseDatabaseTimestampMs(rtdbData) ?? Date.now();

        setSensorStatusByUnit(prev => ({
            ...prev,
            [deviceId]: {
                gps: rtdbData.gps_status === 'OK' || rtdbData.gps_status === 'MOCK' ? 'ok' : 'unknown',
                dht11: (rtdbData.temperature != null || rtdbData.humidity != null) ? 'ok' : 'error',
                mpu6050: rtdbData.movement != null ? 'ok' : 'unknown',
                wifi: rtdbData.dht_status === 'OK' ? 'ok' : 'error',
            },
        }));

        setFleet(prev => {
            const existing = prev[deviceId];
            const lastTrail = existing?.history.map(h => [h.lat, h.lng] as [number, number]) ?? [];
            const point: HistoricalPoint = {
                ts: Date.now(),
                lat: data.location.lat,
                lng: data.location.lng,
                temperature: data.temperature,
                humidity: data.humidity,
                gas: data.gas ?? 0,
                falling: data.falling ?? false,
                movement: data.movement,
                status: data.status,
            };

            const shouldAppendPoint = (() => {
                const last = lastTrail[lastTrail.length - 1];
                if (!last) return true;
                return Math.abs(last[0] - data.location.lat) > 0.0001 || Math.abs(last[1] - data.location.lng) > 0.0001;
            })();

            const history = shouldAppendPoint
                ? [...(existing?.history ?? []).slice(-199), point]
                : (existing?.history ?? []);

            return {
                ...prev,
                [deviceId]: {
                    ...data,
                    history,
                    lastHeartbeatMs: databaseHeartbeatMs,
                },
            };
        });

        if (
            alertVisible &&
            activeAlertAutoDismissOnNormal &&
            activeAlertUnitId === deviceId &&
            data.status === 'NORMAL' &&
            data.falling !== true
        ) {
            dismissAlert();
        }

        if (selectedUnitRef.current === deviceId && source === 'realtime') {
            pushAnalytics(data.temperature, data.movement, data.status);
        }

        if (source === 'realtime') {
            const isCritical = data.status === 'EMERGENCY' || data.status === 'SOS' || data.falling === true;
            if (isCritical) {
                await triggerAlert(
                    deviceId,
                    `FFSD: ${data.status} ALERT`,
                    `${deviceId} requires immediate assistance!${data.falling ? ' (FALL DETECTED)' : ''}`,
                    true,
                    { autoDismissOnNormal: true }
                );
            }

            await evaluateGeofence(data);
            await writeIncidentHistory(data);
        }
    }, [
        activeAlertAutoDismissOnNormal,
        activeAlertUnitId,
        alertVisible,
        dismissAlert,
        evaluateGeofence,
        pushAnalytics,
        triggerAlert,
        writeIncidentHistory,
    ]);

    useEffect(() => {
        selectedUnitRef.current = selectedUnitId;
    }, [selectedUnitId]);

    useEffect(() => {
        const zonesRef = ref(rtdb, 'config/geofence_zones');
        const unsubZones = onValue(zonesRef, snap => {
            if (!snap.exists()) {
                setZones(DEFAULT_ZONES);
                setZonesSource('fallback');
                return;
            }

            const parsed = parseZonesFromFirebase(snap.val());
            if (parsed.length === 0) {
                setZones(DEFAULT_ZONES);
                setZonesSource('fallback');
                return;
            }

            setZones(parsed);
            setZonesSource('firebase');
        });

        return () => unsubZones();
    }, []);

    useEffect(() => {
        const unsubs = DEVICE_IDS.map(deviceId => {
            const deviceRef = ref(rtdb, deviceId);
            return onValue(deviceRef, async snap => {
                if (!snap.exists()) return;
                await processIncomingData(deviceId, snap.val(), 'realtime');
            });
        });

        return () => {
            unsubs.forEach(unsub => unsub());
        };
    }, [processIncomingData]);

    useEffect(() => {
        if (!perSecondSearchEnabled) return;

        const interval = setInterval(() => {
            DEVICE_IDS.forEach(async (deviceId) => {
                try {
                    const snapshot = await get(ref(rtdb, deviceId));
                    if (!snapshot.exists()) return;
                    await processIncomingData(deviceId, snapshot.val(), 'poll');
                } catch {
                    // Ignore transient poll failures; realtime listeners continue running.
                }
            });
        }, FIREFIGHTER_SEARCH_INTERVAL_MS);

        return () => clearInterval(interval);
    }, [perSecondSearchEnabled, processIncomingData]);

    useEffect(() => {
        const interval = setInterval(() => setClockTick(Date.now()), 1000);
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        if (!isReplayMode || replayData.length === 0 || !isReplayPlaying) return;
        const intervalMs = Math.max(120, Math.round(700 / replaySpeed));
        const interval = setInterval(() => {
            setReplayCursor(prev => {
                if (prev >= replayData.length - 1) {
                    setIsReplayPlaying(false);
                    return prev;
                }
                return prev + 1;
            });
        }, intervalMs);
        return () => clearInterval(interval);
    }, [isReplayMode, replayData, isReplayPlaying, replaySpeed]);

    useEffect(() => {
        if (!isReplayMode) return;
        loadReplayData(selectedUnitId, replayWindowHours);
    }, [isReplayMode, selectedUnitId, replayWindowHours, loadReplayData]);

    const fleetUnits = useMemo(() => {
        return DEVICE_IDS.map(id => {
            const unit = fleet[id];
            if (!unit) {
                return {
                    id,
                    lat: DEFAULT_COORDS.lat,
                    lng: DEFAULT_COORDS.lng,
                    status: 'OFFLINE' as DeviceState,
                    trail: [] as [number, number][],
                };
            }
            const isOnline = clockTick - unit.lastHeartbeatMs < 60000;
            return {
                id,
                lat: unit.location.lat,
                lng: unit.location.lng,
                status: isOnline ? unit.status : 'OFFLINE',
                trail: unit.history.map(point => [point.lat, point.lng] as [number, number]),
            };
        });
    }, [fleet, clockTick]);

    const selectedUnit = fleet[selectedUnitId] ?? null;
    const isSelectedOnline = selectedUnit ? (clockTick - selectedUnit.lastHeartbeatMs < 60000) : false;
    const displayStatus: DeviceState = selectedUnit
        ? (isSelectedOnline ? selectedUnit.status : 'OFFLINE')
        : 'OFFLINE';

    const selectedStatusStyle = useMemo(
        () => getStatusStyle(displayStatus, palette),
        [displayStatus, palette]
    );

    const selectedSensorStatus = sensorStatusByUnit[selectedUnitId] ?? {
        gps: 'unknown',
        dht11: 'unknown',
        mpu6050: 'unknown',
        wifi: 'unknown',
    };

    const replayPath = isReplayMode
        ? replayData.slice(0, replayCursor + 1).map(point => [point.lat, point.lng] as [number, number])
        : [];

    const breadcrumbPath = useMemo(() => {
        if (!breadcrumbMode || !selectedUnit || selectedUnit.history.length === 0) return [] as [number, number][];
        return selectedUnit.history
            .slice(-breadcrumbDepth)
            .map(point => [point.lat, point.lng] as [number, number]);
    }, [breadcrumbMode, selectedUnit, breadcrumbDepth]);

    const scrubberPoints = useMemo(() => {
        if (replayData.length === 0) return [] as Array<{ index: number; ts: number }>;
        const maxPoints = 28;
        const stride = Math.max(1, Math.floor(replayData.length / maxPoints));
        const points: Array<{ index: number; ts: number }> = [];
        for (let i = 0; i < replayData.length; i += stride) {
            points.push({ index: i, ts: replayData[i].ts });
        }
        if (points[points.length - 1]?.index !== replayData.length - 1) {
            points.push({ index: replayData.length - 1, ts: replayData[replayData.length - 1].ts });
        }
        return points;
    }, [replayData]);

    const fleetStatusCounts = useMemo(() => {
        return fleetUnits.reduce(
            (acc, unit) => {
                acc.total += 1;
                if (unit.status === 'OFFLINE') acc.offline += 1;
                else acc.online += 1;
                if (unit.status === 'EMERGENCY' || unit.status === 'SOS') acc.critical += 1;
                return acc;
            },
            { total: 0, online: 0, offline: 0, critical: 0 }
        );
    }, [fleetUnits]);

    const replayProgressPercent = replayData.length > 1
        ? Math.round((replayCursor / (replayData.length - 1)) * 100)
        : 0;

    const getStatusIcon = (s: DeviceState, color: string, size = 26) => {
        switch (s) {
            case 'NORMAL':    return <ShieldCheck size={size} color={color} strokeWidth={2.2} />;
            case 'WARNING':   return <AlertTriangle size={size} color={color} strokeWidth={2.2} />;
            case 'EMERGENCY': return <Siren size={size} color={color} strokeWidth={2.2} />;
            case 'SOS':       return <Zap size={size} color={color} strokeWidth={2.2} />;
            default:          return <WifiOff size={size} color={color} strokeWidth={2.2} />;
        }
    };

    const tempVal = selectedUnit?.temperature != null && selectedUnit.temperature !== -999
        ? selectedUnit.temperature
        : null;
    const isHighTemp = tempVal !== null && tempVal >= 45;
    const gasVal = selectedUnit?.gas ?? null;
    const isHighGas = gasVal !== null && gasVal >= 150;

    return (
        <SafeAreaView style={[styles.safeArea, { backgroundColor: palette.bg }]}>
            <StatusBar
                barStyle={isDarkMode ? 'light-content' : 'dark-content'}
                backgroundColor={palette.bgElevated}
            />
            <AlarmPlayer ref={alarmRef} />

            {/* Tactical Command Header */}
            <View style={[styles.header, { backgroundColor: palette.bgElevated, borderBottomColor: palette.border }]}>
                <View style={styles.headerLeft}>
                    <View style={[styles.brandBadge, { backgroundColor: palette.accentSoft, borderColor: palette.accent }]}>
                        <Flame size={19} color={palette.accent} strokeWidth={2.4} />
                    </View>
                    <View>
                        <View style={styles.brandTitleRow}>
                            <Text style={[styles.appTitle, { color: palette.text }]}>FFSD</Text>
                            <View style={[styles.commandTag, { backgroundColor: palette.brandSoft }]}>
                                <Text style={[styles.commandTagText, { color: palette.brand }]}>COMMAND</Text>
                            </View>
                        </View>
                        <Text style={[styles.headerSub, { color: palette.subtext }]}>
                            {formatUnitCallsign(selectedUnitId)} • {selectedUnit ? new Date(selectedUnit.lastHeartbeatMs).toLocaleTimeString() : 'Awaiting link'}
                        </Text>
                    </View>
                </View>

                <View style={styles.headerRight}>
                    <TouchableOpacity
                        onPress={toggleTheme}
                        style={[styles.themeToggle, { backgroundColor: palette.card, borderColor: palette.border }]}
                        accessibilityLabel="Toggle color theme"
                    >
                        {isDarkMode
                            ? <Sun size={17} color="#fbbf24" strokeWidth={2.3} />
                            : <Moon size={17} color={palette.subtext} strokeWidth={2.2} />}
                    </TouchableOpacity>
                    <View
                        style={[
                            styles.liveIndicator,
                            {
                                backgroundColor: isSelectedOnline ? palette.successSoft : palette.offlineSoft,
                                borderColor: isSelectedOnline ? palette.success : palette.borderStrong,
                            },
                        ]}
                    >
                        <View
                            style={[
                                styles.liveDot,
                                { backgroundColor: isSelectedOnline ? palette.success : palette.offline },
                            ]}
                        />
                        <Text
                            style={[
                                styles.liveText,
                                { color: isSelectedOnline ? palette.success : palette.subtext },
                            ]}
                        >
                            {isSelectedOnline ? 'LIVE' : 'OFFLINE'}
                        </Text>
                    </View>
                </View>
            </View>

            <ScrollView contentContainerStyle={styles.container} showsVerticalScrollIndicator={false}>
                {/* 4-Column Fleet KPI Strip */}
                <View style={styles.kpiRow}>
                    <View style={[styles.kpiCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
                        <Text style={[styles.kpiLabel, { color: palette.subtext }]}>FLEET</Text>
                        <Text style={[styles.kpiValue, { color: palette.text }]}>{fleetStatusCounts.total}</Text>
                    </View>
                    <View style={[styles.kpiCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
                        <Text style={[styles.kpiLabel, { color: palette.subtext }]}>ONLINE</Text>
                        <Text style={[styles.kpiValue, { color: palette.success }]}>{fleetStatusCounts.online}</Text>
                    </View>
                    <View
                        style={[
                            styles.kpiCard,
                            {
                                backgroundColor: fleetStatusCounts.critical > 0 ? palette.dangerSoft : palette.card,
                                borderColor: fleetStatusCounts.critical > 0 ? palette.danger : palette.border,
                            },
                        ]}
                    >
                        <Text style={[styles.kpiLabel, { color: fleetStatusCounts.critical > 0 ? palette.danger : palette.subtext }]}>
                            CRITICAL
                        </Text>
                        <Text style={[styles.kpiValue, { color: fleetStatusCounts.critical > 0 ? palette.danger : palette.text }]}>
                            {fleetStatusCounts.critical}
                        </Text>
                    </View>
                    <View style={[styles.kpiCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
                        <Text style={[styles.kpiLabel, { color: palette.subtext }]}>SYNC</Text>
                        <Text style={[styles.kpiValue, { color: palette.cyan }]}>1s</Text>
                    </View>
                </View>

                {/* Unified Fleet Unit Selector Cards */}
                <View style={styles.sectionHeaderRow}>
                    <Text style={[styles.sectionTitle, { color: palette.text }]}>Active Personnel</Text>
                    <Text style={[styles.sectionHint, { color: palette.subtext }]}>Tap card to focus</Text>
                </View>

                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.fleetOverviewRow}>
                    {fleetUnits.map(unit => {
                        const fullUnit = fleet[unit.id];
                        const isSelected = unit.id === selectedUnitId;
                        const st = getStatusStyle(unit.status, palette);
                        return (
                            <TouchableOpacity
                                key={unit.id}
                                activeOpacity={0.85}
                                style={[
                                    styles.fleetCard,
                                    {
                                        backgroundColor: palette.card,
                                        borderColor: isSelected ? palette.accent : palette.border,
                                        borderWidth: isSelected ? 2 : 1,
                                    },
                                ]}
                                onPress={() => setSelectedUnitId(unit.id)}
                            >
                                <View style={styles.fleetCardTop}>
                                    <View>
                                        <Text style={[styles.fleetCallsign, { color: palette.text }]}>
                                            {formatUnitCallsign(unit.id)}
                                        </Text>
                                        <Text style={[styles.fleetRawId, { color: palette.subtext }]}>{unit.id}</Text>
                                    </View>
                                    <View style={[styles.unitStatusPill, { backgroundColor: st.softBg }]}>
                                        <Text style={[styles.unitStatusPillText, { color: st.color }]}>{unit.status}</Text>
                                    </View>
                                </View>

                                <View style={[styles.miniStatsGrid, { borderTopColor: palette.border }]}>
                                    <View style={styles.miniStatCell}>
                                        <Text style={[styles.miniStatLabel, { color: palette.muted }]}>TEMP</Text>
                                        <Text style={[styles.miniStatVal, { color: palette.text }]}>
                                            {fullUnit?.temperature != null && fullUnit.temperature !== -999
                                                ? `${fullUnit.temperature.toFixed(1)}°C`
                                                : '--'}
                                        </Text>
                                    </View>
                                    <View style={styles.miniStatCell}>
                                        <Text style={[styles.miniStatLabel, { color: palette.muted }]}>HUMIDITY</Text>
                                        <Text style={[styles.miniStatVal, { color: palette.text }]}>
                                            {fullUnit?.humidity != null ? `${fullUnit.humidity.toFixed(0)}%` : '--'}
                                        </Text>
                                    </View>
                                    <View style={styles.miniStatCell}>
                                        <Text style={[styles.miniStatLabel, { color: palette.muted }]}>GAS</Text>
                                        <Text style={[styles.miniStatVal, { color: palette.text }]}>
                                            {fullUnit?.gas != null ? `${fullUnit.gas} ppm` : '--'}
                                        </Text>
                                    </View>
                                    <View style={styles.miniStatCell}>
                                        <Text style={[styles.miniStatLabel, { color: palette.muted }]}>MOTION</Text>
                                        <Text style={[styles.miniStatVal, { color: palette.text }]}>
                                            {fullUnit?.movement ?? 'STILL'}
                                        </Text>
                                    </View>
                                </View>

                                {isSelected && (
                                    <View style={[styles.selectedBar, { backgroundColor: palette.accentSoft }]}>
                                        <Radio size={11} color={palette.accent} />
                                        <Text style={[styles.selectedBarText, { color: palette.accentText }]}>
                                            LOCKED TARGET
                                        </Text>
                                    </View>
                                )}
                            </TouchableOpacity>
                        );
                    })}
                </ScrollView>

                {/* Hero Operational Status Card */}
                <View
                    style={[
                        styles.heroStatusCard,
                        {
                            backgroundColor: palette.card,
                            borderColor: selectedStatusStyle.color,
                        },
                    ]}
                >
                    <View style={styles.heroMainRow}>
                        <View style={[styles.heroIconWrap, { backgroundColor: selectedStatusStyle.softBg }]}>
                            {getStatusIcon(displayStatus, selectedStatusStyle.color, 28)}
                        </View>
                        <View style={styles.heroTextCol}>
                            <View style={styles.heroBadgeRow}>
                                <Text style={[styles.heroStatusCode, { color: selectedStatusStyle.color }]}>
                                    {displayStatus}
                                </Text>
                                <Text style={[styles.heroUnitTag, { color: palette.subtext }]}>
                                    • {selectedUnitId}
                                </Text>
                            </View>
                            <Text style={[styles.heroHeadline, { color: palette.text }]}>
                                {selectedStatusStyle.headline}
                            </Text>
                            <Text style={[styles.heroDetail, { color: palette.subtext }]}>
                                {selectedStatusStyle.detail}
                            </Text>
                        </View>
                    </View>

                    <View style={[styles.heroMetaBar, { borderTopColor: palette.border }]}>
                        <View style={styles.heroMetaItem}>
                            <Clock size={12} color={palette.subtext} />
                            <Text style={[styles.heroMetaText, { color: palette.subtext }]}>
                                {selectedUnit ? new Date(selectedUnit.lastHeartbeatMs).toLocaleTimeString() : 'No ping'}
                            </Text>
                        </View>
                        <View style={styles.heroMetaItem}>
                            <Shield size={12} color={zonesSource === 'firebase' ? palette.success : palette.warning} />
                            <Text style={[styles.heroMetaText, { color: palette.subtext }]}>
                                Zones: {zonesSource === 'firebase' ? 'Cloud' : 'Local'}
                            </Text>
                        </View>
                        <View style={styles.heroMetaItem}>
                            <MapPin size={12} color={palette.cyan} />
                            <Text style={[styles.heroMetaText, { color: palette.subtext }]}>
                                {selectedUnit
                                    ? `${selectedUnit.location.lat.toFixed(4)}, ${selectedUnit.location.lng.toFixed(4)}`
                                    : 'Default Grid'}
                            </Text>
                        </View>
                    </View>
                </View>

                {/* Fall Detected Emergency Banner */}
                {selectedUnit?.falling && (
                    <View style={[styles.fallAlert, { backgroundColor: palette.danger }]}>
                        <View style={styles.fallIconBox}>
                            <AlertCircle size={22} color="#fff" strokeWidth={2.5} />
                        </View>
                        <View style={{ flex: 1 }}>
                            <Text style={styles.fallAlertText}>FALL IMPACT DETECTED</Text>
                            <Text style={styles.fallAlertSub}>
                                IMU triggered fall threshold on {selectedUnitId}. Verify response immediately.
                            </Text>
                        </View>
                    </View>
                )}

                {/* 2x2 Telemetry Vitals Grid */}
                <View style={styles.sectionHeaderRow}>
                    <Text style={[styles.sectionTitle, { color: palette.text }]}>Live Vitals & Environment</Text>
                    <Text style={[styles.sectionHint, { color: palette.subtext }]}>Real-time node feed</Text>
                </View>

                <View style={styles.vitalsGrid}>
                    {/* Temperature */}
                    <View
                        style={[
                            styles.vitalCard,
                            {
                                backgroundColor: palette.card,
                                borderColor: isHighTemp ? palette.danger : palette.border,
                            },
                        ]}
                    >
                        <View style={styles.vitalTop}>
                            <View style={[styles.vitalIconBg, { backgroundColor: isHighTemp ? palette.dangerSoft : palette.accentSoft }]}>
                                <Thermometer size={18} color={isHighTemp ? palette.danger : palette.accent} />
                            </View>
                            <Text style={[styles.vitalLabel, { color: palette.subtext }]}>TEMPERATURE</Text>
                        </View>
                        <Text style={[styles.vitalValue, { color: isHighTemp ? palette.danger : palette.text }]}>
                            {tempVal !== null ? `${tempVal.toFixed(1)}` : '--'}
                            <Text style={[styles.vitalUnit, { color: palette.subtext }]}> °C</Text>
                        </Text>
                        <Text style={[styles.vitalFooter, { color: isHighTemp ? palette.danger : palette.muted }]}>
                            {isHighTemp ? 'HIGH THERMAL LOAD' : 'Ambient sensor (DHT11)'}
                        </Text>
                    </View>

                    {/* Humidity */}
                    <View style={[styles.vitalCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
                        <View style={styles.vitalTop}>
                            <View style={[styles.vitalIconBg, { backgroundColor: palette.successSoft }]}>
                                <Droplets size={18} color={palette.success} />
                            </View>
                            <Text style={[styles.vitalLabel, { color: palette.subtext }]}>HUMIDITY</Text>
                        </View>
                        <Text style={[styles.vitalValue, { color: palette.text }]}>
                            {selectedUnit?.humidity != null ? `${selectedUnit.humidity.toFixed(1)}` : '--'}
                            <Text style={[styles.vitalUnit, { color: palette.subtext }]}> %</Text>
                        </Text>
                        <Text style={[styles.vitalFooter, { color: palette.muted }]}>Relative air moisture</Text>
                    </View>

                    {/* Gas Level */}
                    <View
                        style={[
                            styles.vitalCard,
                            {
                                backgroundColor: palette.card,
                                borderColor: isHighGas ? palette.danger : palette.border,
                            },
                        ]}
                    >
                        <View style={styles.vitalTop}>
                            <View style={[styles.vitalIconBg, { backgroundColor: isHighGas ? palette.dangerSoft : palette.warningSoft }]}>
                                <Wind size={18} color={isHighGas ? palette.danger : palette.warning} />
                            </View>
                            <Text style={[styles.vitalLabel, { color: palette.subtext }]}>GAS / SMOKE</Text>
                        </View>
                        <Text style={[styles.vitalValue, { color: isHighGas ? palette.danger : palette.text }]}>
                            {gasVal !== null ? `${gasVal}` : '--'}
                            <Text style={[styles.vitalUnit, { color: palette.subtext }]}> PPM</Text>
                        </Text>
                        <Text style={[styles.vitalFooter, { color: isHighGas ? palette.danger : palette.muted }]}>
                            {isHighGas ? 'HAZARDOUS CONCENTRATION' : 'Toxic gas sensor'}
                        </Text>
                    </View>

                    {/* Motion & Posture */}
                    <View style={[styles.vitalCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
                        <View style={styles.vitalTop}>
                            <View
                                style={[
                                    styles.vitalIconBg,
                                    {
                                        backgroundColor: selectedUnit?.movement === 'MOVING' ? palette.cyanSoft : palette.offlineSoft,
                                    },
                                ]}
                            >
                                <Activity
                                    size={18}
                                    color={selectedUnit?.movement === 'MOVING' ? palette.cyan : palette.subtext}
                                />
                            </View>
                            <Text style={[styles.vitalLabel, { color: palette.subtext }]}>MOTION</Text>
                        </View>
                        <Text style={[styles.vitalValue, { color: palette.text, fontSize: 20 }]}>
                            {selectedUnit?.movement ?? 'STILL'}
                        </Text>
                        <Text style={[styles.vitalFooter, { color: palette.muted }]}>
                            Signal quality: {selectedUnit?.signal ?? 0}%
                        </Text>
                    </View>
                </View>

                {/* Tactical Map */}
                <View style={styles.sectionHeaderRow}>
                    <Text style={[styles.sectionTitle, { color: palette.text }]}>Tactical Sector Map</Text>
                    <Text style={[styles.sectionHint, { color: palette.subtext }]}>
                        {isReplayMode ? 'Replay Overlay Active' : '3D Vector & Geofences'}
                    </Text>
                </View>
                <View style={[styles.mapContainer, { borderColor: palette.border, backgroundColor: palette.card }]}>
                    <MapWrapper
                        units={fleetUnits}
                        selectedUnitId={selectedUnitId}
                        zones={zones}
                        replayPath={replayPath}
                        breadcrumbPath={breadcrumbPath}
                        offlineMode={offlineMapMode}
                        isDarkMode={isDarkMode}
                        onSelectUnit={setSelectedUnitId}
                    />
                </View>

                {/* Low-Connectivity & Recovery Controls */}
                <View style={[styles.panelCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
                    <View style={styles.panelHeader}>
                        <View style={styles.panelTitleGroup}>
                            <Route size={17} color={palette.success} />
                            <View>
                                <Text style={[styles.panelEyebrow, { color: palette.subtext }]}>FIELD RESILIENCE</Text>
                                <Text style={[styles.panelTitle, { color: palette.text }]}>Connectivity & Breadcrumbs</Text>
                            </View>
                        </View>
                        <View style={[styles.countPill, { backgroundColor: palette.pillBg }]}>
                            <Text style={[styles.countPillText, { color: palette.text }]}>
                                {breadcrumbPath.length} PTS
                            </Text>
                        </View>
                    </View>

                    <View style={[styles.settingRow, { borderBottomColor: palette.border }]}>
                        <View style={{ flex: 1 }}>
                            <Text style={[styles.settingLabel, { color: palette.text }]}>Offline Map Mode</Text>
                            <Text style={[styles.settingDesc, { color: palette.subtext }]}>
                                Zero-tile vector grid for dead zones
                            </Text>
                        </View>
                        <TouchableOpacity
                            style={[
                                styles.togglePill,
                                { backgroundColor: offlineMapMode ? palette.cyan : palette.pillBg },
                            ]}
                            onPress={() => setOfflineMapMode(prev => !prev)}
                        >
                            <Text style={[styles.togglePillText, { color: offlineMapMode ? '#fff' : palette.subtext }]}>
                                {offlineMapMode ? 'ON' : 'OFF'}
                            </Text>
                        </TouchableOpacity>
                    </View>

                    <View style={styles.settingRow}>
                        <View style={{ flex: 1 }}>
                            <Text style={[styles.settingLabel, { color: palette.text }]}>Breadcrumb Recovery Trail</Text>
                            <Text style={[styles.settingDesc, { color: palette.subtext }]}>
                                Render extraction path behind unit
                            </Text>
                        </View>
                        <TouchableOpacity
                            style={[
                                styles.togglePill,
                                { backgroundColor: breadcrumbMode ? palette.success : palette.pillBg },
                            ]}
                            onPress={() => setBreadcrumbMode(prev => !prev)}
                        >
                            <Text style={[styles.togglePillText, { color: breadcrumbMode ? '#fff' : palette.subtext }]}>
                                {breadcrumbMode ? 'ON' : 'OFF'}
                            </Text>
                        </TouchableOpacity>
                    </View>

                    <View style={[styles.segmentedGroup, { backgroundColor: palette.cardMuted, borderColor: palette.border }]}>
                        {BREADCRUMB_DEPTH_OPTIONS.map(depth => {
                            const active = breadcrumbDepth === depth;
                            return (
                                <TouchableOpacity
                                    key={depth}
                                    style={[
                                        styles.segmentBtn,
                                        active && { backgroundColor: palette.success },
                                    ]}
                                    onPress={() => setBreadcrumbDepth(depth)}
                                    disabled={!breadcrumbMode}
                                >
                                    <Text
                                        style={[
                                            styles.segmentBtnText,
                                            { color: active ? '#fff' : palette.subtext, opacity: breadcrumbMode ? 1 : 0.45 },
                                        ]}
                                    >
                                        Last {depth}
                                    </Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>
                </View>

                {/* Incident Replay Console */}
                <View style={[styles.panelCard, { backgroundColor: palette.card, borderColor: palette.border }]}>
                    <View style={styles.panelHeader}>
                        <View style={styles.panelTitleGroup}>
                            <Clock size={17} color={palette.cyan} />
                            <View>
                                <Text style={[styles.panelEyebrow, { color: palette.subtext }]}>DEBRIEF & AUDIT</Text>
                                <Text style={[styles.panelTitle, { color: palette.text }]}>Incident Replay</Text>
                            </View>
                        </View>
                        <TouchableOpacity
                            style={[
                                styles.togglePill,
                                { backgroundColor: isReplayMode ? palette.cyan : palette.pillBg },
                            ]}
                            onPress={() => {
                                const next = !isReplayMode;
                                setIsReplayMode(next);
                                setIsReplayPlaying(false);
                            }}
                        >
                            <Text style={[styles.togglePillText, { color: isReplayMode ? '#fff' : palette.subtext }]}>
                                {isReplayMode ? 'ACTIVE' : 'OFF'}
                            </Text>
                        </TouchableOpacity>
                    </View>

                    <View style={styles.replayConfigGrid}>
                        <View style={{ flex: 1 }}>
                            <Text style={[styles.configLabel, { color: palette.subtext }]}>LOOKBACK</Text>
                            <View style={[styles.segmentedGroup, { backgroundColor: palette.cardMuted, borderColor: palette.border }]}>
                                {[1, 3, 6].map(hours => {
                                    const active = replayWindowHours === hours;
                                    return (
                                        <TouchableOpacity
                                            key={hours}
                                            style={[styles.segmentBtn, active && { backgroundColor: palette.brand }]}
                                            onPress={() => setReplayWindowHours(hours)}
                                        >
                                            <Text style={[styles.segmentBtnText, { color: active ? '#fff' : palette.subtext }]}>
                                                {hours}h
                                            </Text>
                                        </TouchableOpacity>
                                    );
                                })}
                            </View>
                        </View>

                        <View style={{ flex: 1.35 }}>
                            <Text style={[styles.configLabel, { color: palette.subtext }]}>SPEED</Text>
                            <View style={[styles.segmentedGroup, { backgroundColor: palette.cardMuted, borderColor: palette.border }]}>
                                {REPLAY_SPEED_OPTIONS.map(speed => {
                                    const active = replaySpeed === speed;
                                    return (
                                        <TouchableOpacity
                                            key={speed}
                                            style={[styles.segmentBtn, active && { backgroundColor: palette.cyan }]}
                                            onPress={() => setReplaySpeed(speed)}
                                        >
                                            <Text style={[styles.segmentBtnText, { color: active ? '#fff' : palette.subtext }]}>
                                                {speed}x
                                            </Text>
                                        </TouchableOpacity>
                                    );
                                })}
                            </View>
                        </View>
                    </View>

                    {/* Transport Controls */}
                    <View style={styles.replayControls}>
                        <TouchableOpacity
                            style={[styles.transportBtn, { backgroundColor: palette.cardMuted, borderColor: palette.border }]}
                            onPress={() => setReplayCursor(0)}
                            disabled={replayData.length === 0}
                        >
                            <RotateCcw size={15} color={palette.text} />
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.transportBtn, { backgroundColor: palette.cardMuted, borderColor: palette.border }]}
                            onPress={() => setReplayCursor(Math.max(0, replayCursor - 1))}
                            disabled={replayData.length === 0}
                        >
                            <ChevronLeft size={16} color={palette.text} />
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[
                                styles.playBtn,
                                {
                                    backgroundColor: (!isReplayMode || replayData.length === 0) ? palette.pillBg : palette.cyan,
                                },
                            ]}
                            onPress={() => setIsReplayPlaying(prev => !prev)}
                            disabled={!isReplayMode || replayData.length === 0}
                        >
                            {isReplayPlaying
                                ? <Pause size={15} color="#fff" />
                                : <Play size={15} color="#fff" />}
                            <Text style={styles.playBtnText}>
                                {isReplayPlaying ? 'Pause' : 'Play'}
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.transportBtn, { backgroundColor: palette.cardMuted, borderColor: palette.border }]}
                            onPress={() => setReplayCursor(Math.min(replayData.length - 1, replayCursor + 1))}
                            disabled={replayData.length === 0}
                        >
                            <ChevronRight size={16} color={palette.text} />
                        </TouchableOpacity>
                    </View>

                    {/* Timeline Progress Bar */}
                    <View style={[styles.timelineTrack, { backgroundColor: palette.cardMuted }]}>
                        <View
                            style={[
                                styles.timelineFill,
                                { backgroundColor: palette.cyan, width: `${replayProgressPercent}%` },
                            ]}
                        />
                    </View>

                    <View style={styles.replayMetaRow}>
                        <Text style={[styles.replayMeta, { color: palette.subtext }]}>
                            Cursor: <Text style={{ color: palette.text, fontWeight: '700' }}>{formatReplayTime(replayData[replayCursor]?.ts)}</Text>
                        </Text>
                        <Text style={[styles.replayMeta, { color: palette.subtext }]}>
                            Frames: <Text style={{ color: palette.text, fontWeight: '700' }}>{replayData.length}</Text>
                        </Text>
                    </View>

                    {scrubberPoints.length > 0 && (
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scrubberRow}>
                            {scrubberPoints.map(point => {
                                const active = point.index <= replayCursor;
                                return (
                                    <TouchableOpacity
                                        key={`${point.index}-${point.ts}`}
                                        style={[
                                            styles.scrubberPoint,
                                            { backgroundColor: active ? palette.cyan : palette.cardMuted, borderColor: active ? palette.cyan : palette.border },
                                        ]}
                                        onPress={() => setReplayCursor(point.index)}
                                    >
                                        <Text style={[styles.scrubberPointText, { color: active ? '#fff' : palette.subtext }]}>
                                            {formatReplayTime(point.ts)}
                                        </Text>
                                    </TouchableOpacity>
                                );
                            })}
                        </ScrollView>
                    )}
                </View>

                {/* Analytics & Sensor Diagnostics */}
                <AnalyticsPanel
                    tempHistory={tempHistory}
                    movementHistory={movementHistory}
                    statusCounts={statusCounts}
                    sensorStatus={selectedSensorStatus}
                    isDarkMode={isDarkMode}
                />

                {/* Footer */}
                <View style={[styles.footer, { borderTopColor: palette.border }]}>
                    <Text style={[styles.footerText, { color: palette.subtext }]}>
                        © 2026 Power Pulse Team • Fire Fighter Safety Device
                    </Text>
                    <Text style={[styles.footerSubtext, { color: palette.muted }]}>
                        FFSD Tactical Command v1.0.0
                    </Text>
                </View>
            </ScrollView>

            {/* Critical Alert Modal */}
            <Modal visible={alertVisible} transparent animationType="fade">
                <View style={styles.modalOverlay}>
                    <View style={[styles.modalBox, { backgroundColor: '#0b1222', borderColor: palette.danger }]}>
                        <View style={[styles.modalTopStrip, { backgroundColor: palette.danger }]}>
                            <Siren size={16} color="#fff" />
                            <Text style={styles.modalStripText}>PRIORITY EMERGENCY DISPATCH</Text>
                        </View>
                        <View style={styles.modalBody}>
                            <View style={styles.modalIconRing}>
                                <Siren size={34} color="#ef4444" strokeWidth={2.4} />
                            </View>
                            <Text style={styles.modalTitle}>CRITICAL ALERT</Text>
                            {activeAlertUnitId && (
                                <View style={styles.modalUnitBadge}>
                                    <Text style={styles.modalUnitBadgeText}>
                                        {formatUnitCallsign(activeAlertUnitId)} ({activeAlertUnitId})
                                    </Text>
                                </View>
                            )}
                            <Text style={styles.modalMessage}>{alertMessage}</Text>
                            <TouchableOpacity style={styles.modalDismiss} onPress={dismissAlert}>
                                <Text style={styles.modalDismissText}>ACKNOWLEDGE & SILENCE</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </View>
            </Modal>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safeArea: {
        flex: 1,
        paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0,
    },
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderBottomWidth: 1,
    },
    headerLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
    },
    brandBadge: {
        width: 38,
        height: 38,
        borderRadius: 11,
        borderWidth: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    brandTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
    },
    appTitle: {
        fontSize: 19,
        fontWeight: '900',
        letterSpacing: 1,
    },
    commandTag: {
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 5,
    },
    commandTagText: {
        fontSize: 9,
        fontWeight: '800',
        letterSpacing: 0.8,
    },
    headerSub: {
        fontSize: 11,
        fontWeight: '600',
        marginTop: 2,
    },
    headerRight: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    themeToggle: {
        width: 36,
        height: 36,
        borderRadius: 10,
        borderWidth: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    liveIndicator: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 10,
        borderWidth: 1,
    },
    liveDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
    },
    liveText: {
        fontSize: 11,
        fontWeight: '800',
        letterSpacing: 0.8,
    },
    container: {
        padding: 16,
        paddingBottom: 36,
    },
    kpiRow: {
        flexDirection: 'row',
        gap: 8,
        marginBottom: 18,
    },
    kpiCard: {
        flex: 1,
        borderRadius: 14,
        borderWidth: 1,
        paddingVertical: 10,
        paddingHorizontal: 10,
        alignItems: 'center',
    },
    kpiLabel: {
        fontSize: 9,
        fontWeight: '800',
        letterSpacing: 0.9,
        marginBottom: 3,
    },
    kpiValue: {
        fontSize: 18,
        fontWeight: '900',
        fontVariant: ['tabular-nums'],
    },
    sectionHeaderRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'baseline',
        marginBottom: 10,
    },
    sectionTitle: {
        fontSize: 15,
        fontWeight: '800',
        letterSpacing: 0.2,
    },
    sectionHint: {
        fontSize: 11,
        fontWeight: '600',
    },
    fleetOverviewRow: {
        gap: 12,
        marginBottom: 16,
    },
    fleetCard: {
        width: 215,
        borderRadius: 18,
        padding: 13,
    },
    fleetCardTop: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        marginBottom: 10,
    },
    fleetCallsign: {
        fontSize: 14,
        fontWeight: '900',
        letterSpacing: 0.3,
    },
    fleetRawId: {
        fontSize: 11,
        fontWeight: '600',
        marginTop: 1,
    },
    unitStatusPill: {
        paddingHorizontal: 7,
        paddingVertical: 3,
        borderRadius: 7,
    },
    unitStatusPillText: {
        fontSize: 10,
        fontWeight: '800',
        letterSpacing: 0.5,
    },
    miniStatsGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        borderTopWidth: 1,
        paddingTop: 10,
        rowGap: 8,
    },
    miniStatCell: {
        width: '50%',
    },
    miniStatLabel: {
        fontSize: 9,
        fontWeight: '800',
        letterSpacing: 0.6,
    },
    miniStatVal: {
        fontSize: 13,
        fontWeight: '800',
        marginTop: 1,
        fontVariant: ['tabular-nums'],
    },
    selectedBar: {
        marginTop: 10,
        paddingVertical: 5,
        borderRadius: 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
    },
    selectedBarText: {
        fontSize: 10,
        fontWeight: '800',
        letterSpacing: 0.7,
    },
    heroStatusCard: {
        borderRadius: 20,
        borderWidth: 1.5,
        padding: 16,
        marginBottom: 16,
        elevation: 3,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.12,
        shadowRadius: 8,
    },
    heroMainRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
    },
    heroIconWrap: {
        width: 54,
        height: 54,
        borderRadius: 16,
        justifyContent: 'center',
        alignItems: 'center',
    },
    heroTextCol: {
        flex: 1,
    },
    heroBadgeRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginBottom: 2,
    },
    heroStatusCode: {
        fontSize: 11,
        fontWeight: '900',
        letterSpacing: 1.1,
    },
    heroUnitTag: {
        fontSize: 11,
        fontWeight: '700',
    },
    heroHeadline: {
        fontSize: 17,
        fontWeight: '900',
    },
    heroDetail: {
        fontSize: 12,
        fontWeight: '500',
        marginTop: 2,
        lineHeight: 16,
    },
    heroMetaBar: {
        marginTop: 12,
        paddingTop: 10,
        borderTopWidth: 1,
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        gap: 8,
    },
    heroMetaItem: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
    },
    heroMetaText: {
        fontSize: 11,
        fontWeight: '600',
        fontVariant: ['tabular-nums'],
    },
    fallAlert: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        padding: 14,
        borderRadius: 16,
        marginBottom: 16,
        shadowColor: '#ef4444',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.35,
        shadowRadius: 10,
        elevation: 6,
    },
    fallIconBox: {
        width: 40,
        height: 40,
        borderRadius: 12,
        backgroundColor: 'rgba(255,255,255,0.2)',
        justifyContent: 'center',
        alignItems: 'center',
    },
    fallAlertText: {
        color: '#fff',
        fontSize: 15,
        fontWeight: '900',
        letterSpacing: 0.8,
    },
    fallAlertSub: {
        color: 'rgba(255,255,255,0.9)',
        fontSize: 12,
        fontWeight: '600',
        marginTop: 2,
    },
    vitalsGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 10,
        marginBottom: 18,
    },
    vitalCard: {
        width: '48%',
        flexGrow: 1,
        borderRadius: 18,
        borderWidth: 1,
        padding: 14,
    },
    vitalTop: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        marginBottom: 10,
    },
    vitalIconBg: {
        width: 32,
        height: 32,
        borderRadius: 10,
        justifyContent: 'center',
        alignItems: 'center',
    },
    vitalLabel: {
        fontSize: 10,
        fontWeight: '800',
        letterSpacing: 0.8,
    },
    vitalValue: {
        fontSize: 24,
        fontWeight: '900',
        fontVariant: ['tabular-nums'],
    },
    vitalUnit: {
        fontSize: 13,
        fontWeight: '700',
    },
    vitalFooter: {
        fontSize: 11,
        fontWeight: '600',
        marginTop: 4,
    },
    mapContainer: {
        height: 390,
        borderRadius: 20,
        borderWidth: 1,
        overflow: 'hidden',
        marginBottom: 16,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.16,
        shadowRadius: 10,
        elevation: 4,
    },
    panelCard: {
        borderRadius: 18,
        borderWidth: 1,
        padding: 16,
        marginBottom: 14,
    },
    panelHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 14,
    },
    panelTitleGroup: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
    panelEyebrow: {
        fontSize: 9,
        fontWeight: '800',
        letterSpacing: 0.9,
    },
    panelTitle: {
        fontSize: 15,
        fontWeight: '800',
    },
    countPill: {
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 8,
    },
    countPillText: {
        fontSize: 11,
        fontWeight: '800',
        fontVariant: ['tabular-nums'],
    },
    settingRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingBottom: 12,
        marginBottom: 12,
        borderBottomWidth: 1,
        gap: 12,
    },
    settingLabel: {
        fontSize: 14,
        fontWeight: '700',
    },
    settingDesc: {
        fontSize: 11,
        fontWeight: '500',
        marginTop: 2,
    },
    togglePill: {
        paddingHorizontal: 14,
        paddingVertical: 7,
        borderRadius: 999,
        minWidth: 64,
        alignItems: 'center',
    },
    togglePillText: {
        fontSize: 11,
        fontWeight: '900',
        letterSpacing: 0.6,
    },
    segmentedGroup: {
        flexDirection: 'row',
        padding: 4,
        borderRadius: 12,
        borderWidth: 1,
        gap: 4,
    },
    segmentBtn: {
        flex: 1,
        paddingVertical: 7,
        borderRadius: 8,
        alignItems: 'center',
    },
    segmentBtnText: {
        fontSize: 12,
        fontWeight: '800',
    },
    replayConfigGrid: {
        flexDirection: 'row',
        gap: 10,
        marginBottom: 12,
    },
    configLabel: {
        fontSize: 9,
        fontWeight: '800',
        letterSpacing: 0.8,
        marginBottom: 5,
    },
    replayControls: {
        flexDirection: 'row',
        gap: 8,
        marginBottom: 12,
    },
    transportBtn: {
        width: 42,
        height: 40,
        borderRadius: 11,
        borderWidth: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    playBtn: {
        flex: 1,
        height: 40,
        borderRadius: 11,
        flexDirection: 'row',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 6,
    },
    playBtnText: {
        color: '#fff',
        fontSize: 13,
        fontWeight: '800',
    },
    timelineTrack: {
        height: 5,
        borderRadius: 999,
        overflow: 'hidden',
        marginBottom: 10,
    },
    timelineFill: {
        height: '100%',
        borderRadius: 999,
    },
    replayMetaRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
    },
    replayMeta: {
        fontSize: 12,
        fontWeight: '600',
        fontVariant: ['tabular-nums'],
    },
    scrubberRow: {
        gap: 6,
        marginTop: 10,
    },
    scrubberPoint: {
        borderRadius: 999,
        borderWidth: 1,
        paddingHorizontal: 10,
        paddingVertical: 5,
    },
    scrubberPointText: {
        fontSize: 10,
        fontWeight: '700',
        fontVariant: ['tabular-nums'],
    },
    modalOverlay: {
        flex: 1,
        backgroundColor: 'rgba(2, 6, 23, 0.82)',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 24,
    },
    modalBox: {
        borderRadius: 24,
        width: '100%',
        maxWidth: 350,
        borderWidth: 2,
        overflow: 'hidden',
        shadowColor: '#ef4444',
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.45,
        shadowRadius: 24,
        elevation: 12,
    },
    modalTopStrip: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 10,
    },
    modalStripText: {
        color: '#fff',
        fontSize: 11,
        fontWeight: '900',
        letterSpacing: 1.2,
    },
    modalBody: {
        padding: 24,
        alignItems: 'center',
    },
    modalIconRing: {
        width: 68,
        height: 68,
        borderRadius: 34,
        backgroundColor: 'rgba(239, 68, 68, 0.16)',
        borderWidth: 1.5,
        borderColor: 'rgba(239, 68, 68, 0.45)',
        justifyContent: 'center',
        alignItems: 'center',
        marginBottom: 14,
    },
    modalTitle: {
        fontSize: 22,
        fontWeight: '900',
        color: '#ef4444',
        letterSpacing: 1.5,
        marginBottom: 8,
    },
    modalUnitBadge: {
        backgroundColor: 'rgba(255,255,255,0.08)',
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 8,
        marginBottom: 12,
    },
    modalUnitBadgeText: {
        color: '#f8fafc',
        fontSize: 12,
        fontWeight: '800',
    },
    modalMessage: {
        fontSize: 14,
        color: '#cbd5e1',
        textAlign: 'center',
        lineHeight: 20,
        marginBottom: 22,
    },
    modalDismiss: {
        backgroundColor: '#ef4444',
        paddingVertical: 14,
        width: '100%',
        borderRadius: 14,
        alignItems: 'center',
    },
    modalDismissText: {
        color: '#fff',
        fontSize: 14,
        fontWeight: '900',
        letterSpacing: 1.4,
    },
    footer: {
        marginTop: 24,
        paddingTop: 16,
        borderTopWidth: 1,
        alignItems: 'center',
        paddingBottom: 16,
    },
    footerText: {
        fontSize: 12,
        fontWeight: '700',
    },
    footerSubtext: {
        fontSize: 10,
        marginTop: 4,
    },
});
