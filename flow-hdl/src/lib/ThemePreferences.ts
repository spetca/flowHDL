import type {ElectronAPI} from '../types/electron.d.ts';

export type Theme = 'light' | 'dark';
type Preferences = Pick<ElectronAPI, 'getPreferences' | 'setPreferences'>;
type LegacyStorage = () => Pick<Storage, 'getItem' | 'removeItem'>;
const isTheme = (value: unknown): value is Theme => value === 'light' || value === 'dark';

function clearLegacy(storage: LegacyStorage) {
    try { storage().removeItem('flow.theme'); } catch { /* Browser storage is optional. */ }
}

export async function loadThemePreference(api: Preferences, storage: LegacyStorage, isCurrent: () => boolean): Promise<Theme | undefined> {
    const preferences = await api.getPreferences();
    if (!isCurrent()) return;
    if (isTheme(preferences.theme)) {
        clearLegacy(storage);
        return preferences.theme;
    }
    let legacy: unknown;
    try { legacy = storage().getItem('flow.theme'); } catch { return; }
    if (!isTheme(legacy)) return;
    // Keep the old value until the desktop preference write succeeds.
    await api.setPreferences({theme: legacy});
    clearLegacy(storage);
    return legacy;
}

export async function saveThemePreference(api: Preferences, storage: LegacyStorage, theme: Theme): Promise<void> {
    await api.setPreferences({theme});
    clearLegacy(storage);
}
