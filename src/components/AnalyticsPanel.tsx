import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, LayoutChangeEvent } from 'react-native';
import Svg, { Path, Defs, LinearGradient, Stop, Circle, Line } from 'react-native-svg';
import { Cpu, Satellite, Thermometer, Wifi, Activity } from 'lucide-react-native';
import { getThemePalette } from '../theme/tokens';

export interface SensorStatus {
    gps: 'ok' | 'error' | 'searching' | 'unknown';
    dht11: 'ok' | 'error' | 'unknown';
    mpu6050: 'ok' | 'error' | 'unknown';
    wifi: 'ok' | 'error' | 'unknown';
    gpsStatusText?: string;
}

interface AnalyticsProps {
    tempHistory: { time: string; temp: number }[];
    movementHistory: { time: string; moving: number }[];
    statusCounts: { name: string; value: number; color: string }[];
    sensorStatus: SensorStatus;
    isDarkMode?: boolean;
}

export default function AnalyticsPanel({
    tempHistory,
    movementHistory,
    statusCounts,
    sensorStatus,
    isDarkMode = false,
}: AnalyticsProps) {
    const palette = useMemo(() => getThemePalette(isDarkMode), [isDarkMode]);
    const [chartWidth, setChartWidth] = useState(280);

    const onChartLayout = (e: LayoutChangeEvent) => {
        const w = Math.floor(e.nativeEvent.layout.width);
        if (w > 0 && w !== chartWidth) setChartWidth(w);
    };

    const sensors = [
        { key: 'gps', label: 'GPS Module', sub: 'Location Lock', status: sensorStatus.gps, Icon: Satellite },
        { key: 'dht11', label: 'DHT11 Sensor', sub: 'Temp & RH', status: sensorStatus.dht11, Icon: Thermometer },
        { key: 'mpu6050', label: 'MPU6050 IMU', sub: 'Motion & Fall', status: sensorStatus.mpu6050, Icon: Cpu },
        { key: 'wifi', label: 'Telemetry Link', sub: 'Node Uplink', status: sensorStatus.wifi, Icon: Wifi },
    ];

    const totalStatusSamples = useMemo(
        () => statusCounts.reduce((sum, item) => sum + item.value, 0),
        [statusCounts]
    );

    const movingPercent = useMemo(() => {
        if (movementHistory.length === 0) return null;
        const movingCount = movementHistory.filter(m => m.moving === 1).length;
        return Math.round((movingCount / movementHistory.length) * 100);
    }, [movementHistory]);

    const tempStats = useMemo(() => {
        if (tempHistory.length === 0) return null;
        const values = tempHistory.map(p => p.temp);
        const min = Math.min(...values);
        const max = Math.max(...values);
        const latest = values[values.length - 1];
        return { min, max, latest };
    }, [tempHistory]);

    const chartGeometry = useMemo(() => {
        const height = 96;
        const padX = 6;
        const padY = 10;
        if (tempHistory.length < 2) return null;

        const values = tempHistory.map(p => p.temp);
        const min = Math.min(...values);
        const max = Math.max(...values);
        const span = Math.max(2, max - min);
        const usableW = Math.max(40, chartWidth - padX * 2);
        const usableH = height - padY * 2;

        const pts = values.map((v, idx) => {
            const x = padX + (idx / (values.length - 1)) * usableW;
            const y = padY + (1 - (v - min) / span) * usableH;
            return { x, y };
        });

        const linePath = pts
            .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
            .join(' ');

        const last = pts[pts.length - 1];
        const first = pts[0];
        const areaPath = `${linePath} L ${last.x.toFixed(1)} ${height} L ${first.x.toFixed(1)} ${height} Z`;

        return { height, linePath, areaPath, last };
    }, [tempHistory, chartWidth]);

    const getSensorBadge = (status: string) => {
        if (status === 'ok') {
            return { text: 'ONLINE', color: palette.success, bg: palette.successSoft };
        }
        if (status === 'searching') {
            return { text: 'SYNC', color: palette.warning, bg: palette.warningSoft };
        }
        if (status === 'unknown') {
            return { text: 'WAIT', color: palette.muted, bg: palette.offlineSoft };
        }
        return { text: 'FAULT', color: palette.danger, bg: palette.dangerSoft };
    };

    return (
        <View style={styles.wrapper}>
            {/* Temperature Telemetry Trend */}
            <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border }]}>
                <View style={styles.cardHeader}>
                    <View>
                        <Text style={[styles.cardEyebrow, { color: palette.subtext }]}>THERMAL TELEMETRY</Text>
                        <Text style={[styles.cardTitle, { color: palette.text }]}>Temperature Trend</Text>
                    </View>
                    {tempStats ? (
                        <View style={styles.tempStatGroup}>
                            <Text style={[styles.tempCurrent, { color: palette.accent }]}>
                                {tempStats.latest.toFixed(1)}°C
                            </Text>
                            <Text style={[styles.tempRange, { color: palette.subtext }]}>
                                {tempStats.min.toFixed(0)}° – {tempStats.max.toFixed(0)}°
                            </Text>
                        </View>
                    ) : (
                        <View style={[styles.badgePill, { backgroundColor: palette.pillBg }]}>
                            <Text style={[styles.badgePillText, { color: palette.subtext }]}>AWAITING DATA</Text>
                        </View>
                    )}
                </View>

                <View style={styles.chartBox} onLayout={onChartLayout}>
                    {chartGeometry ? (
                        <Svg width={chartWidth} height={chartGeometry.height}>
                            <Defs>
                                <LinearGradient id="tempGrad" x1="0" y1="0" x2="0" y2="1">
                                    <Stop offset="0%" stopColor={palette.accent} stopOpacity="0.35" />
                                    <Stop offset="100%" stopColor={palette.accent} stopOpacity="0.02" />
                                </LinearGradient>
                            </Defs>
                            <Line
                                x1="0"
                                y1={chartGeometry.height * 0.5}
                                x2={chartWidth}
                                y2={chartGeometry.height * 0.5}
                                stroke={palette.borderStrong}
                                strokeDasharray="4,4"
                                strokeWidth="1"
                            />
                            <Path d={chartGeometry.areaPath} fill="url(#tempGrad)" />
                            <Path
                                d={chartGeometry.linePath}
                                fill="none"
                                stroke={palette.accent}
                                strokeWidth={2.5}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                            />
                            <Circle
                                cx={chartGeometry.last.x}
                                cy={chartGeometry.last.y}
                                r={4.5}
                                fill={palette.accent}
                                stroke={palette.card}
                                strokeWidth={2}
                            />
                        </Svg>
                    ) : (
                        <View style={[styles.emptyChart, { backgroundColor: palette.cardMuted, borderColor: palette.border }]}>
                            <Activity size={18} color={palette.muted} />
                            <Text style={[styles.emptyChartText, { color: palette.subtext }]}>
                                Live thermal curve renders once 2+ packets arrive
                            </Text>
                        </View>
                    )}
                </View>

                {movingPercent !== null && (
                    <View style={[styles.activityFooter, { borderTopColor: palette.border }]}>
                        <Text style={[styles.activityLabel, { color: palette.subtext }]}>
                            Active Movement Ratio ({movementHistory.length} samples)
                        </Text>
                        <Text style={[styles.activityValue, { color: palette.cyan }]}>{movingPercent}% MOVING</Text>
                    </View>
                )}
            </View>

            {/* Hardware & Sensor Diagnostics */}
            <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border }]}>
                <View style={styles.cardHeader}>
                    <View>
                        <Text style={[styles.cardEyebrow, { color: palette.subtext }]}>ONBOARD HARDWARE</Text>
                        <Text style={[styles.cardTitle, { color: palette.text }]}>Sensor Diagnostics</Text>
                    </View>
                </View>

                <View style={styles.sensorGrid}>
                    {sensors.map(({ key, label, sub, status, Icon }) => {
                        const badge = getSensorBadge(status);
                        return (
                            <View
                                key={key}
                                style={[
                                    styles.sensorTile,
                                    { backgroundColor: palette.cardMuted, borderColor: palette.border },
                                ]}
                            >
                                <View style={styles.sensorTileTop}>
                                    <View style={[styles.sensorIconCircle, { backgroundColor: badge.bg }]}>
                                        <Icon size={15} color={badge.color} />
                                    </View>
                                    <View style={[styles.statusBadge, { backgroundColor: badge.bg }]}>
                                        <Text style={[styles.statusBadgeText, { color: badge.color }]}>{badge.text}</Text>
                                    </View>
                                </View>
                                <Text style={[styles.sensorName, { color: palette.text }]}>{label}</Text>
                                <Text style={[styles.sensorSub, { color: palette.subtext }]}>{sub}</Text>
                            </View>
                        );
                    })}
                </View>
            </View>

            {/* Session Status Distribution */}
            <View style={[styles.card, { backgroundColor: palette.card, borderColor: palette.border }]}>
                <View style={styles.cardHeader}>
                    <View>
                        <Text style={[styles.cardEyebrow, { color: palette.subtext }]}>SESSION LOG</Text>
                        <Text style={[styles.cardTitle, { color: palette.text }]}>Status Breakdown</Text>
                    </View>
                    <View style={[styles.badgePill, { backgroundColor: palette.pillBg }]}>
                        <Text style={[styles.badgePillText, { color: palette.subtext }]}>
                            {totalStatusSamples} EVENTS
                        </Text>
                    </View>
                </View>

                <View style={styles.breakdownList}>
                    {statusCounts.map((sc, i) => {
                        const pct = totalStatusSamples > 0 ? Math.round((sc.value / totalStatusSamples) * 100) : 0;
                        return (
                            <View key={i} style={styles.statBlock}>
                                <View style={styles.statRow}>
                                    <View style={styles.statLabelRow}>
                                        <View style={[styles.statDot, { backgroundColor: sc.color }]} />
                                        <Text style={[styles.statLabel, { color: palette.text }]}>{sc.name}</Text>
                                    </View>
                                    <Text style={[styles.statValue, { color: palette.subtext }]}>
                                        <Text style={{ color: sc.color, fontWeight: '800' }}>{sc.value}</Text> ({pct}%)
                                    </Text>
                                </View>
                                <View style={[styles.progressTrack, { backgroundColor: palette.cardMuted }]}>
                                    <View
                                        style={[
                                            styles.progressFill,
                                            { backgroundColor: sc.color, width: `${Math.max(pct, sc.value > 0 ? 4 : 0)}%` },
                                        ]}
                                    />
                                </View>
                            </View>
                        );
                    })}
                </View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    wrapper: {
        gap: 14,
    },
    card: {
        borderRadius: 18,
        padding: 16,
        borderWidth: 1,
        elevation: 2,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.08,
        shadowRadius: 6,
    },
    cardHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 14,
    },
    cardEyebrow: {
        fontSize: 10,
        fontWeight: '800',
        letterSpacing: 1,
        marginBottom: 2,
    },
    cardTitle: {
        fontSize: 16,
        fontWeight: '800',
    },
    badgePill: {
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
    },
    badgePillText: {
        fontSize: 10,
        fontWeight: '800',
        letterSpacing: 0.6,
    },
    tempStatGroup: {
        alignItems: 'flex-end',
    },
    tempCurrent: {
        fontSize: 18,
        fontWeight: '900',
        fontVariant: ['tabular-nums'],
    },
    tempRange: {
        fontSize: 11,
        fontWeight: '600',
        fontVariant: ['tabular-nums'],
    },
    chartBox: {
        minHeight: 96,
        justifyContent: 'center',
    },
    emptyChart: {
        height: 80,
        borderRadius: 12,
        borderWidth: 1,
        borderStyle: 'dashed',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingHorizontal: 14,
    },
    emptyChartText: {
        fontSize: 12,
        fontWeight: '600',
    },
    activityFooter: {
        marginTop: 12,
        paddingTop: 10,
        borderTopWidth: 1,
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
    },
    activityLabel: {
        fontSize: 12,
        fontWeight: '600',
    },
    activityValue: {
        fontSize: 12,
        fontWeight: '800',
        letterSpacing: 0.4,
    },
    sensorGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 10,
    },
    sensorTile: {
        width: '48%',
        flexGrow: 1,
        borderRadius: 14,
        padding: 12,
        borderWidth: 1,
    },
    sensorTileTop: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 10,
    },
    sensorIconCircle: {
        width: 30,
        height: 30,
        borderRadius: 9,
        justifyContent: 'center',
        alignItems: 'center',
    },
    statusBadge: {
        paddingHorizontal: 7,
        paddingVertical: 3,
        borderRadius: 6,
    },
    statusBadgeText: {
        fontSize: 10,
        fontWeight: '800',
        letterSpacing: 0.5,
    },
    sensorName: {
        fontSize: 13,
        fontWeight: '800',
    },
    sensorSub: {
        fontSize: 11,
        fontWeight: '600',
        marginTop: 2,
    },
    breakdownList: {
        gap: 12,
    },
    statBlock: {
        gap: 6,
    },
    statRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
    },
    statLabelRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    statDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    statLabel: {
        fontSize: 13,
        fontWeight: '700',
    },
    statValue: {
        fontSize: 12,
        fontWeight: '600',
        fontVariant: ['tabular-nums'],
    },
    progressTrack: {
        height: 7,
        borderRadius: 999,
        overflow: 'hidden',
    },
    progressFill: {
        height: '100%',
        borderRadius: 999,
    },
});
