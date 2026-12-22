import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import {ThemeProvider} from "./context/ThemeContext.tsx";
import "./index.css";
import "./theme.css";
import 'katex/dist/katex.min.css';

// @ts-ignore
ReactDOM.createRoot(document.getElementById("root")).render(
    <React.StrictMode>
        <ThemeProvider><App/></ThemeProvider>
    </React.StrictMode>
);
