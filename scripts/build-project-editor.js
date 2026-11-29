#!/usr/bin/env node
'use strict';
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const entry = path.join(__dirname, 'project-editor-src/entry.js');
const outfile = path.join(root, 'public/vendor/project-editor/index.js');

esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  outfile,
  minify: true,
  sourcemap: false,
  target: ['es2020'],
  legalComments: 'none',
  logLevel: 'info',
}).catch((e) => { console.error(e); process.exit(1); });
