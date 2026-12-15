import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import {ThemeProvider} from "./context/ThemeContext.tsx";
import "./index.css";
import "./theme.css";
import 'katex/dist/katex.min.css';
import {loader} from '@monaco-editor/react';

// Resolve from the document so both Vite HTTP and packaged file:// work offline.
loader.config({paths:{vs:new URL('./vendor/monaco/vs', document.baseURI).href}});

// @ts-ignore
ReactDOM.createRoot(document.getElementById("root")).render(
    <React.StrictMode>
        <ThemeProvider><App/></ThemeProvider>
    </React.StrictMode>
);
