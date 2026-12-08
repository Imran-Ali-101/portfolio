# Imran - Web Developer

Portfolio site for Imran, a freelance web developer working on WordPress/WooCommerce
themes, GTM/GA4/Facebook CAPI server-side tracking, and frontend builds.

The site is presented as a single dark application window: a macOS-style title bar,
a sidebar with a lantern hanging from a cord, and a content panel that changes with
the selected section.

## Stack

- Vite + React 19 (JavaScript, `.jsx` components only)
- Tailwind CSS v4 via `@tailwindcss/vite`
- Inter Variable from `@fontsource-variable/inter`
- No other UI libraries

## Run locally

```bash
npm install
npm run dev
```

Vite prints the local URL (usually http://localhost:5173).

## Build

```bash
npm run build
npm run preview
```

The build expects every component module to exist, including the lantern,
its physics and lighting hooks, and the content panel.

## Layout of the source

```
src/
  main.jsx               App entry, mounts <App />
  App.jsx                Window shell: title bar, sidebar, content panel
  index.css              Tailwind entry, design tokens, shared base styles
  data/nav.js            Section definitions used by the navigation
  components/
    TitleBar.jsx         macOS-style window chrome
    Sidebar.jsx          Desktop sidebar + mobile section bar
    Lantern.jsx          (owned by the lantern agent)
    ContentPanel.jsx     (owned by the content agent)
  hooks/
    useLanternPhysics.js (owned by the lantern agent)
    useLanternLighting.js (owned by the lantern agent)
```
