import { DeviceState } from '../lib/types';

export interface ThemePalette {
    isDark: boolean;
    bg: string;
    bgElevated: string;
    card: string;
    cardMuted: string;
    text: string;
    subtext: string;
    muted: string;
    border: string;
    borderStrong: string;
    accent: string;
    accentSoft: string;
    accentText: string;
    brand: string;
    brandSoft: string;
    cyan: string;
    cyanSoft: string;
    success: string;
    successSoft: string;
    warning: string;
    warningSoft: string;
    danger: string;
    dangerSoft: string;
    sos: string;
    sosSoft: string;
    offline: string;
    offlineSoft: string;
    pillBg: string;
}

export const DARK_PALETTE: ThemePalette = {
    isDark: true,
    bg: '#060b16',
    bgElevated: '#0b1222',
    card: '#111a2e',
    cardMuted: '#16223b',
    text: '#f8fafc',
    subtext: '#94a3b8',
    muted: '#64748b',
    border: '#1e293b',
    borderStrong: '#334155',
    accent: '#f97316',
    accentSoft: 'rgba(249, 115, 22, 0.16)',
    accentText: '#fb923c',
    brand: '#6366f1',
    brandSoft: 'rgba(99, 102, 241, 0.18)',
    cyan: '#0ea5e9',
    cyanSoft: 'rgba(14, 165, 233, 0.16)',
    success: '#10b981',
    successSoft: 'rgba(16, 185, 129, 0.16)',
    warning: '#f59e0b',
    warningSoft: 'rgba(245, 158, 11, 0.16)',
    danger: '#ef4444',
    dangerSoft: 'rgba(239, 68, 68, 0.18)',
    sos: '#a855f7',
    sosSoft: 'rgba(168, 85, 247, 0.18)',
    offline: '#64748b',
    offlineSoft: 'rgba(100, 116, 139, 0.18)',
    pillBg: '#1b2842',
};

export const LIGHT_PALETTE: ThemePalette = {
    isDark: false,
    bg: '#eef2f7',
    bgElevated: '#f8fafc',
    card: '#ffffff',
    cardMuted: '#f1f5f9',
    text: '#0f172a',
    subtext: '#475569',
    muted: '#64748b',
    border: '#e2e8f0',
    borderStrong: '#cbd5e1',
    accent: '#ea580c',
    accentSoft: '#ffedd5',
    accentText: '#c2410c',
    brand: '#4f46e5',
    brandSoft: '#e0e7ff',
    cyan: '#0284c7',
    cyanSoft: '#e0f2fe',
    success: '#059669',
    successSoft: '#d1fae5',
    warning: '#d97706',
    warningSoft: '#fef3c7',
    danger: '#dc2626',
    dangerSoft: '#fee2e2',
    sos: '#9333ea',
    sosSoft: '#f3e8ff',
    offline: '#64748b',
    offlineSoft: '#e2e8f0',
    pillBg: '#e2e8f0',
};

export function getThemePalette(isDarkMode: boolean): ThemePalette {
    return isDarkMode ? DARK_PALETTE : LIGHT_PALETTE;
}

export interface StatusStyle {
    color: string;
    softBg: string;
    label: string;
    headline: string;
    detail: string;
}

export function getStatusStyle(status: DeviceState, palette: ThemePalette): StatusStyle {
    switch (status) {
        case 'NORMAL':
            return {
                color: palette.success,
                softBg: palette.successSoft,
                label: 'NOMINAL',
                headline: 'All Systems Nominal',
                detail: 'Vitals and position within operational thresholds.',
            };
        case 'WARNING':
            return {
                color: palette.warning,
                softBg: palette.warningSoft,
                label: 'WARNING',
                headline: 'Elevated Risk Detected',
                detail: 'Monitor environmental vitals and unit movement closely.',
            };
        case 'EMERGENCY':
            return {
                color: palette.danger,
                softBg: palette.dangerSoft,
                label: 'EMERGENCY',
                headline: 'Critical Emergency State',
                detail: 'Immediate command intervention and extraction required.',
            };
        case 'SOS':
            return {
                color: palette.sos,
                softBg: palette.sosSoft,
                label: 'SOS BEACON',
                headline: 'Manual SOS Triggered',
                detail: 'Firefighter activated distress signal — dispatch rescue.',
            };
        default:
            return {
                color: palette.offline,
                softBg: palette.offlineSoft,
                label: 'OFFLINE',
                headline: 'Telemetry Link Lost',
                detail: 'No heartbeat received in the last 60 seconds.',
            };
    }
}
