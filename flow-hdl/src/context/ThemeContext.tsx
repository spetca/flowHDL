import {createContext, useContext, useEffect, useRef, useState, type ReactNode} from "react";
import {loadThemePreference, saveThemePreference, type Theme} from '../lib/ThemePreferences.ts';

export type {Theme};
const ThemeContext = createContext<{theme: Theme; setTheme: (theme: Theme) => void; themeError: string}>({theme: "dark", setTheme: () => {}, themeError: ''});

export function ThemeProvider({children}: {children: ReactNode}) {
    const [theme, updateTheme] = useState<Theme>(() => {
        return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    });
    const [themeError, setThemeError] = useState('');
    const changed = useRef(false);
    useEffect(() => {
        let active = true;
        const isCurrent = () => active && !changed.current;
        const api = window.electronAPI;
        if (api) void loadThemePreference(api, () => localStorage, isCurrent).then(value => {
            if (isCurrent() && value) updateTheme(value);
        }).catch(error => { if (isCurrent()) setThemeError('Could not load theme preference: ' + String(error)); });
        return () => { active = false; };
    }, []);
    useEffect(() => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.style.colorScheme = theme;
    }, [theme]);
    const setTheme = (value: Theme) => {
        changed.current = true;
        updateTheme(value);
        setThemeError('');
        const api = window.electronAPI;
        if (api) void saveThemePreference(api, () => localStorage, value).catch(error => {
            setThemeError('Theme changed for this session but could not be saved: ' + String(error));
        });
    };
    return <ThemeContext.Provider value={{theme, setTheme, themeError}}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);
