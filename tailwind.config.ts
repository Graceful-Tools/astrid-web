import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";

import {
  inkColors,
  ringColors,
  semanticColors,
  shadcnColors,
  themeBackgroundColors,
  themeBorderColors,
  themeTextColors,
  tokenDurations,
  tokenEasings,
  tokenOpacity,
  tokenFontSizes,
  tokenLayers,
  tokenScale,
  tokenSpacing,
} from "./lib/design/tailwind-theme";

// all in fixtures is set to tailwind v3 as interims solutions

const config: Config = {
    darkMode: "class",
    content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "*.{js,ts,jsx,tsx,mdx}"
  ],
  theme: {
  	extend: {
  		screens: {
  			'cols2': '910px',
  		},
  		// The design tokens (docs/specs/DESIGN_SYSTEM.md). Every colour, size and
  		// duration below is a custom property from packages/astrid-design.
  		colors: {
  			...shadcnColors,
  			...semanticColors,
  		},
  		// A meaning as a glyph is its ink; as a fill, border or ring, itself.
  		textColor: { theme: themeTextColors, ...inkColors },
  		fill: inkColors,
  		stroke: inkColors,
  		// The accent as a ring is the focus border: lighter in Dark.
  		ringColor: ringColors,
  		backgroundColor: { theme: themeBackgroundColors },
  		zIndex: tokenLayers,
  		borderColor: { theme: themeBorderColors },
  		opacity: tokenOpacity,
  		scale: tokenScale,
  		spacing: tokenSpacing,
  		transitionDuration: tokenDurations,
  		transitionTimingFunction: tokenEasings,
  		// Only the type tokens (ADEV-834, audit row P4): the off-token display,
  		// title, subtitle, body, caption and micro sizes are gone.
  		fontSize: tokenFontSizes,
  		// `border` is a hairline: half a point on a high-density screen (DS20).
  		// `border-1` is a whole point, for a border the spec sizes in points
  		// (a Decision card's 1 pt edge).
  		borderWidth: { DEFAULT: 'var(--hairline-width)', '1': '1px' },
  		// The radius tokens, step for step (ADEV-834, audit row P3): 12 / 8 / 6, as
  		// iOS's radius.lg / md / sm. shadcn's --radius (10) is gone.
  		borderRadius: {
  			lg: 'var(--astrid-radius-lg)',
  			md: 'var(--astrid-radius-md)',
  			sm: 'var(--astrid-radius-sm)'
  		},
  		keyframes: {
  			'accordion-down': {
  				from: {
  					height: '0'
  				},
  				to: {
  					height: 'var(--radix-accordion-content-height)'
  				}
  			},
  			'accordion-up': {
  				from: {
  					height: 'var(--radix-accordion-content-height)'
  				},
  				to: {
  					height: '0'
  				}
  			}
  		},
  		animation: {
  			'accordion-down': 'accordion-down var(--astrid-motion-spring-duration) ease-out',
  			'accordion-up': 'accordion-up var(--astrid-motion-spring-duration) ease-out'
  		}
  	}
  },
  plugins: [tailwindcssAnimate],
};
export default config;
