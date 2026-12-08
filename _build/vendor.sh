#!/usr/bin/env bash
# Copy the browser libraries Redline uses into vendor/ (run from the repo root).
# CI runs this; vendor/ is not committed.
set -euo pipefail
npm install --no-save --no-audit --no-fund --silent
N=node_modules
rm -rf vendor && mkdir -p vendor/three/addons/controls vendor/three/addons/loaders vendor/occt vendor/pdfjs
cp $N/three/build/three.module.js $N/three/build/three.core.js vendor/three/
cp $N/three/examples/jsm/controls/OrbitControls.js vendor/three/addons/controls/
cp $N/three/examples/jsm/loaders/STLLoader.js vendor/three/addons/loaders/
cp $N/three/LICENSE vendor/three/
cp $N/occt-import-js/dist/occt-import-js.js $N/occt-import-js/dist/occt-import-js.wasm $N/occt-import-js/dist/occt-import-js-worker.js vendor/occt/
cp $N/occt-import-js/dist/license.* vendor/occt/
cp $N/pdfjs-dist/build/pdf.min.mjs $N/pdfjs-dist/build/pdf.worker.min.mjs $N/pdfjs-dist/LICENSE vendor/pdfjs/
cp $N/@supabase/supabase-js/dist/umd/supabase.js vendor/supabase.js
echo "vendor ready"
