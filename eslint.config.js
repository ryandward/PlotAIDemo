import tsParser from '@typescript-eslint/parser'
import { createArchitectureLint } from 'stablekit.ts/eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist', 'src/lib/agent/**', 'src/data/**', 'src/App.tsx']),

  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
  },

  // The whole UI is held to the architecture lint: the shell, every view,
  // every shared component and the canvas plots. Colour lives in CSS, state
  // reaches CSS through data-attributes, and no JSX child is conditional.
  createArchitectureLint({
    stateTokens: [],
    variantProps: [],
    banColorUtilities: false,
    files: [
      'src/main.tsx',
      'src/Shell.tsx',
      'src/Sandbox.tsx',
      'src/views/**/*.{tsx,ts}',
      'src/components/**/*.{tsx,ts}',
      'src/plots/**/*.ts',
      'src/lib/plot/**/*.ts',
    ],
  }),
])
