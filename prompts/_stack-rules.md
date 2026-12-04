Rules every app from this factory follows:
- The app is the Vite + React + TypeScript project in this folder. Keep it a single-page app that runs entirely in the browser: no backend, no database, no calls to outside services. Keep data in memory or in localStorage.
- `npm run build` must finish with no errors. The factory serves the built app with `npm run preview`.
- Clock rule: when anything depends on today's date or the current time, take it from the URL parameter `now` if it is present (for example `?now=2026-12-05` or `?now=2026-12-05T09:30`) and from the real clock otherwise. Tests use this to pin the date. The starter already has this as `now()` in `src/clock.ts`; call it wherever you would call `new Date()` for the current moment.
- Opening the app's address in a fresh browser shows the starting screen with no leftover data.
- Every field and button has a visible text label. Testers find things by the text a person can read.
- Text that a requirement puts in double quotes must appear on the page exactly as written.
- Add a package only when you need it.
