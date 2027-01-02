#!/bin/sh
if [ "${DAYBOARD_PARALLEL_BUILD:-}" != 1 ]; then
  npm run build:native || exit $?
  exec electron-vite build "$@"
fi

# Swift writes resources/bin, Vite writes out/. Join both before npm runs postbuild.
npm run build:native &
native=$!
status=0
electron-vite build "$@" || status=$?
wait "$native" || status=$?
exit "$status"
