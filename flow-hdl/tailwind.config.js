/** @type {import('tailwindcss').Config} */
export default {
    content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
    theme: {
        extend: {
            colors: {
                matte: "#070b0f",
                panel: "rgb(var(--panel-rgb) / <alpha-value>)",
                border: "rgb(var(--border-rgb) / <alpha-value>)",
                black: "rgb(var(--base-rgb) / <alpha-value>)",
                white: "rgb(var(--ink-rgb) / <alpha-value>)",
                gray: Object.fromEntries([100,200,300,400,500,600,700,800,900].map(level => [level, `rgb(var(--gray-${level}) / <alpha-value>)`])),
                "border-active": "#444c56",
                cyan: "rgb(var(--accent-rgb) / <alpha-value>)",
                green: "#00ff41",
                amber: "#ffb800",
                red: "#ff3b3b",
            },
            fontFamily: {
                sans: ["Inter", "system-ui", "sans-serif"],
                mono: ["JetBrains Mono", "monospace"],
            },
        },
    },
    plugins: [],
};
