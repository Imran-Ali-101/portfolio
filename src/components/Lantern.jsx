import { forwardRef } from 'react'
import './Lantern.css'

/**
 * Vintage black-iron lantern that hangs on the sidebar cord.
 *
 * Geometry contract (for the physics/lighting hooks):
 * - Root is 76x96px, absolutely positioned at left:28px (cord center) with
 *   margin-left:-38px so the lantern is centered on the cord.
 * - transform-origin is 50% 0 (the hanging ring / cord pivot) so swing
 *   rotation reads naturally.
 * - The flame's visual center sits at y=59.5 in the 96px viewBox = 62% of the
 *   root height. The physics hook uses this ratio to align the flame with the
 *   active menu row.
 *
 * Visual layers (SVG): hanging ring + hook, weathered iron cap with vents,
 * glass globe with warm amber gradients/highlights, a live flame + blurred
 * halo, iron cage wires, and a base/fuel cup with a bottom finial.
 *
 * Light mode (theme === 'light', rendered as data-mode="sun"): the same root
 * element MORPHES into a warm sun. The iron lantern SVG fades out (shrink,
 * slight rotate, blur) while the sun SVG blooms in (scale up from ~0.4, rotate
 * in) — both share the same 600ms ease-in-out morph. Root geometry and the
 * ~62% flame-centre ratio are identical for both visuals, so the spring swing
 * and row alignment are untouched.
 */
export default forwardRef(function Lantern({ orientation = 'vertical', theme = 'dark' }, ref) {
  return (
    <div ref={ref} className={'lantern' + (orientation === 'horizontal' ? ' lantern--horizontal' : '')} data-mode={theme === 'light' ? 'sun' : 'lantern'} aria-hidden="true">
      <svg
        className="lantern-svg"
        viewBox="0 0 76 96"
        width="76"
        height="96"
        xmlns="http://www.w3.org/2000/svg"
        focusable="false"
      >
        <defs>
          {/* ---- Metal gradients ---- */}
          <linearGradient id="lantern-metal-dark" x1="0" y1="0" x2="0.3" y2="1">
            <stop offset="0%" stopColor="#3a3f48" />
            <stop offset="35%" stopColor="#23262c" />
            <stop offset="100%" stopColor="#14161a" />
          </linearGradient>
          <linearGradient id="lantern-metal-mid" x1="0" y1="0" x2="0.4" y2="1">
            <stop offset="0%" stopColor="#4a4f58" />
            <stop offset="30%" stopColor="#2d3138" />
            <stop offset="100%" stopColor="#181a1f" />
          </linearGradient>
          <linearGradient id="lantern-metal-cap" x1="0.2" y1="0" x2="0.8" y2="1">
            <stop offset="0%" stopColor="#4d525b" />
            <stop offset="20%" stopColor="#2f333a" />
            <stop offset="55%" stopColor="#1c1f25" />
            <stop offset="100%" stopColor="#121418" />
          </linearGradient>
          <linearGradient id="lantern-metal-base" x1="0.1" y1="0" x2="0.6" y2="1">
            <stop offset="0%" stopColor="#444850" />
            <stop offset="30%" stopColor="#2a2d33" />
            <stop offset="100%" stopColor="#14161a" />
          </linearGradient>
          {/* Specular highlight for iron edges */}
          <linearGradient id="lantern-rim" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#6a6e76" stopOpacity="0" />
            <stop offset="35%" stopColor="#8a8e96" stopOpacity="0.55" />
            <stop offset="50%" stopColor="#a0a4aa" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#6a6e76" stopOpacity="0" />
          </linearGradient>

          {/* ---- Glass globe gradients ---- */}
          <linearGradient id="lantern-glass" x1="0.2" y1="0" x2="0.8" y2="1">
            <stop offset="0%" stopColor="#ffe0a8" stopOpacity="0.28" />
            <stop offset="25%" stopColor="#ffbf66" stopOpacity="0.18" />
            <stop offset="60%" stopColor="#ff9a3a" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#d46a1a" stopOpacity="0.22" />
          </linearGradient>
          <linearGradient id="lantern-glass-stroke" x1="0.1" y1="0" x2="0.5" y2="1">
            <stop offset="0%" stopColor="#8a7a62" stopOpacity="0.7" />
            <stop offset="50%" stopColor="#5a5045" stopOpacity="0.5" />
            <stop offset="100%" stopColor="#3a3530" stopOpacity="0.6" />
          </linearGradient>
          <radialGradient id="lantern-glass-inner" cx="50%" cy="55%" r="60%">
            <stop offset="0%" stopColor="#ffb85a" stopOpacity="0.32" />
            <stop offset="55%" stopColor="#ff8a2a" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#ff6a10" stopOpacity="0" />
          </radialGradient>
          {/* Vertical reflection streak on glass */}
          <linearGradient id="lantern-reflection" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#fff6e0" stopOpacity="0" />
            <stop offset="20%" stopColor="#fff6e0" stopOpacity="0.22" />
            <stop offset="50%" stopColor="#fff6e0" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#fff6e0" stopOpacity="0" />
          </linearGradient>

          {/* ---- Flame gradients ---- */}
          <linearGradient id="lantern-flame-outer" x1="0.5" y1="0" x2="0.5" y2="1">
            <stop offset="0%" stopColor="#ffcc66" />
            <stop offset="25%" stopColor="#ff9e2c" />
            <stop offset="70%" stopColor="#ff7018" />
            <stop offset="100%" stopColor="#ff5e00" stopOpacity="0.85" />
          </linearGradient>
          <linearGradient id="lantern-flame-inner" x1="0.5" y1="0" x2="0.5" y2="1">
            <stop offset="0%" stopColor="#fffbe8" />
            <stop offset="40%" stopColor="#ffe6a0" />
            <stop offset="100%" stopColor="#ffb84a" stopOpacity="0.9" />
          </linearGradient>
          <radialGradient id="lantern-flame-core" cx="50%" cy="65%" r="50%">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.95" />
            <stop offset="40%" stopColor="#fff4c8" stopOpacity="0.7" />
            <stop offset="100%" stopColor="#ffcc66" stopOpacity="0" />
          </radialGradient>

          {/* ---- Glow halo filter ---- */}
          <filter id="lantern-glow-blur" x="-80%" y="-60%" width="260%" height="220%" colorInterpolationFilters="sRGB">
            <feGaussianBlur in="SourceGraphic" stdDeviation="4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          <filter id="lantern-halo-blur" x="-100%" y="-80%" width="300%" height="260%" colorInterpolationFilters="sRGB">
            <feGaussianBlur in="SourceGraphic" stdDeviation="5.5" />
          </filter>

          {/* Soft inner haze for the globe */}
          <radialGradient id="lantern-haze" cx="50%" cy="60%" r="55%">
            <stop offset="0%" stopColor="#ffb050" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#ff7a20" stopOpacity="0" />
          </radialGradient>
        </defs>
        {/* =========================================================
            HANGING ASSEMBLY: ring + hook (pivot at the cord)
            ========================================================= */}
        <g className="lantern-hanger">
          {/* Hanging ring - sits on the cord */}
          <ellipse
            cx="38"
            cy="5.5"
            rx="3.8"
            ry="3.5"
            fill="none"
            stroke="url(#lantern-metal-mid)"
            strokeWidth="1.4"
          />
          <ellipse
            cx="38"
            cy="5.5"
            rx="3.8"
            ry="3.5"
            fill="none"
            stroke="url(#lantern-rim)"
            strokeWidth="0.6"
          />
          {/* Short curved hook/link connecting ring to cap finial */}
          <path
            d="M38 9 C38 10.5 36.8 11.2 36.8 12.5 C36.8 13.8 38 14.5 38 16"
            fill="none"
            stroke="#4a4e56"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
          <path
            d="M38 9 C38 10.5 39.2 11.2 39.2 12.5 C39.2 13.8 38 14.5 38 16"
            fill="none"
            stroke="#2a2d33"
            strokeWidth="1.1"
            strokeLinecap="round"
          />
          {/* Small pivot knob where hook meets cap */}
          <circle cx="38" cy="16" r="1.6" fill="url(#lantern-metal-mid)" />
          <circle cx="37.5" cy="15.5" r="0.5" fill="#7a7e86" fillOpacity="0.5" />
        </g>

        {/* =========================================================
            CAP: finial, dome, vent slots, brim
            ========================================================= */}
        <g className="lantern-cap">
          {/* Finial nub */}
          <path
            d="M35.5 18.5 L36.8 16.8 L39.2 16.8 L40.5 18.5 Z"
            fill="url(#lantern-metal-mid)"
          />
          {/* Cap dome */}
          <path
            d="M28 28
               C28 24 30 20.5 34.5 18.5
               L41.5 18.5
               C46 20.5 48 24 48 28
               Z"
            fill="url(#lantern-metal-cap)"
          />
          {/* Cap dome highlight edge */}
          <path
            d="M30 27 C30.5 23.5 33 20.5 37 19.2"
            fill="none"
            stroke="#8a8e96"
            strokeOpacity="0.35"
            strokeWidth="0.8"
            strokeLinecap="round"
          />
          {/* Vent slots (dark openings) */}
          <rect x="32" y="22.5" width="2.2" height="4" rx="0.5" fill="#0f1114" fillOpacity="0.85" />
          <rect x="36.9" y="21.8" width="2.2" height="4.5" rx="0.5" fill="#0f1114" fillOpacity="0.9" />
          <rect x="41.8" y="22.5" width="2.2" height="4" rx="0.5" fill="#0f1114" fillOpacity="0.85" />
          {/* Vent slot inner glow (warm light leaking through) */}
          <rect x="32.4" y="23.2" width="1.4" height="2.2" rx="0.3" fill="#ff9e2c" fillOpacity="0.18" />
          <rect x="37.3" y="22.5" width="1.4" height="2.5" rx="0.3" fill="#ff9e2c" fillOpacity="0.22" />
          <rect x="42.2" y="23.2" width="1.4" height="2.2" rx="0.3" fill="#ff9e2c" fillOpacity="0.18" />
          {/* Cap brim / collar */}
          <path
            d="M24.5 28 L51.5 28 L50 31 L26 31 Z"
            fill="url(#lantern-metal-dark)"
          />
          <line x1="25" y1="28.3" x2="51" y2="28.3" stroke="#7a7e86" strokeOpacity="0.4" strokeWidth="0.6" />
          <line x1="26.5" y1="30.7" x2="49.5" y2="30.7" stroke="#0a0b0d" strokeOpacity="0.6" strokeWidth="0.6" />
        </g>
        {/* =========================================================
            GLASS GLOBE: warm amber translucency, highlights, haze
            ========================================================= */}
        <g className="lantern-globe">
          {/* Outer glass body */}
          <path
            d="M26 31
               L24 36
               C22.5 41 22 48 22 52
               C22 58 23 64 25 68
               L27.5 73
               L48.5 73
               L51 68
               C53 64 54 58 54 52
               C54 48 53.5 41 52 36
               L50 31
               Z"
            fill="url(#lantern-glass)"
            stroke="url(#lantern-glass-stroke)"
            strokeWidth="0.8"
          />

          {/* Inner warm haze (lit by the flame) */}
          <ellipse cx="38" cy="58" rx="13" ry="14" fill="url(#lantern-haze)" />

          {/* Soft inner glow pool near flame */}
          <ellipse cx="38" cy="60" rx="10" ry="10" fill="url(#lantern-glass-inner)" />

          {/* Glass rim highlight (left edge) */}
          <path
            d="M25.2 38 C24 44 23.8 50 24.2 56 C24.6 62 26 67 27.5 70"
            fill="none"
            stroke="#fff0d0"
            strokeOpacity="0.2"
            strokeWidth="1.2"
            strokeLinecap="round"
          />

          {/* Reflection streak */}
          <path
            d="M28.5 37 C27.8 43 27.5 50 28 58 C28.3 63 29 67 30 70"
            fill="none"
            stroke="url(#lantern-reflection)"
            strokeWidth="2.4"
            strokeLinecap="round"
          />

          {/* Secondary faint reflection (right side) */}
          <path
            d="M49 42 C49.8 48 49.8 54 49 60"
            fill="none"
            stroke="#ffe8c0"
            strokeOpacity="0.08"
            strokeWidth="1"
            strokeLinecap="round"
          />

          {/* Top glass lip highlight */}
          <line x1="28" y1="32.2" x2="48" y2="32.2" stroke="#fff0d0" strokeOpacity="0.18" strokeWidth="0.7" strokeLinecap="round" />
        </g>

        {/* =========================================================
            CAGE / FRAME: iron wires over the glass
            ========================================================= */}
        <g className="lantern-cage" stroke="#2a2d33" strokeWidth="1" fill="none" strokeLinecap="round">
          {/* Vertical side frames */}
          <line x1="26.5" y1="31" x2="27.8" y2="73" />
          <line x1="49.5" y1="31" x2="48.2" y2="73" />
          {/* Center vertical frame (subtle, behind flame) */}
          <line x1="38" y1="31.5" x2="38" y2="72.5" strokeOpacity="0.35" strokeWidth="0.7" />
          {/* Horizontal mid band */}
          <path d="M23.2 52 L52.8 52" strokeOpacity="0.3" strokeWidth="0.7" />
          {/* Frame rivets */}
          <circle cx="26.8" cy="32" r="0.8" fill="#4a4e56" stroke="none" />
          <circle cx="49.2" cy="32" r="0.8" fill="#4a4e56" stroke="none" />
          <circle cx="28" cy="72" r="0.8" fill="#4a4e56" stroke="none" />
          <circle cx="48" cy="72" r="0.8" fill="#4a4e56" stroke="none" />
        </g>
        {/* =========================================================
            FLAME + HALO (animated via Lantern.css)
            Flame visual center: y=59.5 (62% of 96px root height).
            ========================================================= */}
        <g className="lantern-flame-group">
          {/* Soft halo behind the flame (blurred, pulsed by CSS) */}
          <ellipse
            className="lantern-halo"
            cx="38"
            cy="60"
            rx="10"
            ry="11"
            fill="#ff9a30"
            fillOpacity="0.35"
            filter="url(#lantern-halo-blur)"
          />

          {/* Flame group: flickers via CSS transform/opacity */}
          <g className="lantern-flame">
            {/* Outer flame body */}
            <path
              d="M38 48
                 C43 54 44.5 59 42.5 64
                 C40.5 69 38 71 38 71
                 C38 71 35.5 69 33.5 64
                 C31.5 59 33 54 38 48
                 Z"
              fill="url(#lantern-flame-outer)"
            />
            {/* Mid flame tongue */}
            <path
              d="M38 51
                 C41.5 56 42.5 60 41 64
                 C39.8 67 38 68.5 38 68.5
                 C38 68.5 36.2 67 35 64
                 C33.5 60 34.5 56 38 51
                 Z"
              fill="#ffb84a"
              fillOpacity="0.7"
            />
            {/* Inner bright flame */}
            <path
              d="M38 55.5
                 C40.2 59 40.8 62 39.8 65
                 C39.1 67 38 68.2 38 68.2
                 C38 68.2 36.9 67 36.2 65
                 C35.2 62 35.8 59 38 55.5
                 Z"
              fill="url(#lantern-flame-inner)"
            />
            {/* White-hot core */}
            <ellipse
              cx="38"
              cy="63.5"
              rx="1.8"
              ry="3"
              fill="url(#lantern-flame-core)"
            />
          </g>

          {/* Wick */}
          <rect x="37.2" y="69.5" width="1.6" height="4" rx="0.4" fill="#3a2e22" />
          <rect x="37.4" y="69.5" width="1.2" height="1.2" rx="0.3" fill="#5a4a38" />
        </g>
        {/* =========================================================
            BASE / FUEL CUP: iron body, rim, bottom finial
            ========================================================= */}
        <g className="lantern-base">
          {/* Top seat ring (where globe meets base) */}
          <path
            d="M24.5 73 L51.5 73 L50 76.5 L26 76.5 Z"
            fill="url(#lantern-metal-dark)"
          />
          <line x1="25.2" y1="73.3" x2="50.8" y2="73.3" stroke="#7a7e86" strokeOpacity="0.35" strokeWidth="0.6" />

          {/* Main fuel cup */}
          <path
            d="M27 76.5
               L28.5 85
               C28.8 86.5 30.5 87.5 33 87.8
               L43 87.8
               C45.5 87.5 47.2 86.5 47.5 85
               L49 76.5
               Z"
            fill="url(#lantern-metal-base)"
          />
          {/* Cup highlight */}
          <path
            d="M29.5 78 C30 82 31 84.5 33.5 86"
            fill="none"
            stroke="#8a8e96"
            strokeOpacity="0.25"
            strokeWidth="0.8"
            strokeLinecap="round"
          />
          {/* Cup horizontal band detail */}
          <path d="M28 80.5 L48 80.5" stroke="#0f1114" strokeOpacity="0.45" strokeWidth="0.7" />
          <path d="M28.2 81.2 L47.8 81.2" stroke="#6a6e76" strokeOpacity="0.12" strokeWidth="0.5" />

          {/* Small fill-cap nub on the side */}
          <rect x="46.5" y="78.5" width="2.8" height="2" rx="0.6" fill="#3a3e45" />
          <rect x="46.8" y="78.8" width="2.2" height="0.6" rx="0.3" fill="#6a6e76" fillOpacity="0.3" />

          {/* Bottom taper */}
          <path
            d="M33 87.8 L34.5 91 L41.5 91 L43 87.8 Z"
            fill="url(#lantern-metal-dark)"
          />

          {/* Bottom finial */}
          <path
            d="M35.5 91 L36.5 93.5 C37 94.5 39 94.5 39.5 93.5 L40.5 91 Z"
            fill="#2a2d33"
          />
          <ellipse cx="38" cy="91" rx="2.8" ry="0.8" fill="#4a4e56" fillOpacity="0.5" />
        </g>
      </svg>

      {/*
        =========================================================
            SUN (light mode): warm glowing sun that the same
            hanging lantern element morphs into. Shares the 76x96
            viewBox with the iron lantern so the root geometry and
            the ~62% flame-centre ratio carry over to the horizontal
            rail unchanged.
            ========================================================= */}
      <svg
        className="lantern-sun"
        viewBox="0 0 76 96"
        width="76"
        height="96"
        xmlns="http://www.w3.org/2000/svg"
        focusable="false"
      >
        <defs>
          {/* Warm sun core gradient: #fff6c8 -> #ffd34a -> #ff9e2c -> transparent */}
          <radialGradient id="lantern-sun-core" cx="50%" cy="55%" r="50%">
            <stop offset="0%" stopColor="#fff6c8" />
            <stop offset="35%" stopColor="#ffd34a" />
            <stop offset="70%" stopColor="#ff9e2c" />
            <stop offset="100%" stopColor="#ff9e2c" stopOpacity="0" />
          </radialGradient>
          {/* Soft halo blur for the sun */}
          <filter id="lantern-sun-blur" x="-100%" y="-100%" width="300%" height="300%" colorInterpolationFilters="sRGB">
            <feGaussianBlur in="SourceGraphic" stdDeviation="3.5" />
          </filter>
        </defs>

        {/* Soft warm halo behind the sun core (blurred circle) */}
        <circle className="lantern-sun-halo" cx="38" cy="59.5" r="14" fill="#ffb84a" fillOpacity="0.35" filter="url(#lantern-sun-blur)" />

        {/* Slow-rotating tapered rays radiating from the sun core */}
        <g className="lantern-sun-rays">
          {Array.from({ length: 8 }, (_, i) => {
            const angle = (Math.PI / 4) * i - Math.PI / 2;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            const normalX = -sin;
            const normalY = cos;
            const inner = 10.5;
            const outer = 18;
            const widthInner = 1.0;
            const widthOuter = 0.15;
            const ax = 38 - cos * inner - normalX * widthInner;
            const ay = 59.5 - sin * inner - normalY * widthInner;
            const bx = 38 - cos * inner + normalX * widthInner;
            const by = 59.5 - sin * inner + normalY * widthInner;
            const dx = 38 + cos * outer - normalX * widthOuter;
            const dy = 59.5 + sin * outer - normalY * widthOuter;
            const ex = 38 + cos * outer + normalX * widthOuter;
            const ey = 59.5 + sin * outer + normalY * widthOuter;
            const rayPath = `M${ax} ${ay} L${bx} ${by} L${ex} ${ey} L${dx} ${dy} Z`;
            return (
              <path key={i} d={rayPath} fill="#ffd28a" fillOpacity="0.45" />
            );
          })}
        </g>

        {/* Sun core */}
        <circle className="lantern-sun-core" cx="38" cy="59.5" r="10" fill="url(#lantern-sun-core)" />
      </svg>
    </div>
  )
})
