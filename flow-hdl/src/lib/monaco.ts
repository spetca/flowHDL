import {loader} from '@monaco-editor/react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import 'monaco-editor/esm/vs/editor/edcore.main.js';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/systemverilog/systemverilog.contribution.js';
import 'monaco-editor/esm/vs/language/json/monaco.contribution.js';

loader.config({monaco});
export {default} from '@monaco-editor/react';
